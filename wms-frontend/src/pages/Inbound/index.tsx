import React, { useCallback, useEffect, useState } from 'react';
import { Descriptions, Drawer, Empty, Popconfirm, Spin, Table } from 'antd';
import { useNavigate } from 'react-router-dom';
import request, { isStaleError } from '../../utils/request';
import Authorized from '../../components/Authorized';
import ReasonModal, { type ReasonValues } from '../../components/ReasonModal';
import { canDoAction, useRole } from '../../router/permissions';
import CreateReceivingModal from './components/CreateReceivingModal';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import {
  V4PageHeader,
  V4Card,
  V4FilterBar,
  V4DataTable,
  V4StatusPill,
  V4KpiCard,
  IconInbound,
  IconPda,
  IconPlus,
  IconAlert,
  IconWarehouse,
  type V4Column,
  type V4Tone,
  type V4RowActionItem,
} from '../../components/v4';

type ReceivingStatus =
  | 'PENDING'
  | 'ARRIVED'
  | 'CHECKING'
  | 'RECEIVING'
  | 'COMPLETED'
  | 'PUTAWAY_PENDING'
  | 'PUTAWAY_PARTIAL'
  | 'PUTAWAY_COMPLETED'
  | 'EXCEPTION'
  | 'EXCEPTION_CLOSED';

interface ReceivingItem {
  id: string;
  receivingNo: string;
  customerName: string;
  trackingNo: string;
  expectedQuantity: number | null;
  actualQuantity: number;
  status: ReceivingStatus;
  storageType?: string;
  blindReceipt?: boolean;
  containerNo?: string | null;
  discrepancyStatus?: 'NONE' | 'OPEN' | 'RESOLVED';
  createdAt: string;
}

interface ReceivingDetail {
  id: string;
  receivingNo: string;
  status: ReceivingStatus;
  trackingNo?: string | null;
  storageType?: string | null;
  expectedQuantity?: number;
  actualQuantity?: number;
  createdAt?: string;
  customer?: { name?: string } | null;
  warehouse?: { code?: string; name?: string } | null;
  items?: Array<{
    id: string;
    expectedQty: number;
    receivedQty: number;
    product?: { sku?: string; name?: string; barcode?: string | null };
  }>;
}

interface RowAction {
  key: string;
  en: string;
  zh: string;
  endpoint: string;
  perm?: string;
  danger?: boolean;
}

const RECEIVE = 'receiving.receive';
const EXCEPTION: RowAction = {
  key: 'exception',
  en: 'Flag Issue',
  zh: '标记异常',
  endpoint: 'exception',
  danger: true,
};

const ACTIONS: Partial<Record<ReceivingStatus, RowAction[]>> = {
  PENDING: [
    { key: 'arrive', en: 'Arrive', zh: '到货', endpoint: 'arrive', perm: RECEIVE },
    { key: 'check', en: 'Direct Check', zh: '直接验货', endpoint: 'check', perm: RECEIVE },
    EXCEPTION,
  ],
  ARRIVED: [
    { key: 'check', en: 'Start Check', zh: '开始验货', endpoint: 'check', perm: RECEIVE },
    EXCEPTION,
  ],
  CHECKING: [EXCEPTION],
  RECEIVING: [
    { key: 'complete', en: 'Complete', zh: '完成入库', endpoint: 'complete', perm: RECEIVE },
    EXCEPTION,
  ],
  EXCEPTION: [
    { key: 'check', en: 'Re-check', zh: '重新验货', endpoint: 'check', perm: RECEIVE },
    {
      key: 'close-exception',
      en: 'Close Issue',
      zh: '关闭异常',
      endpoint: 'close-exception',
      perm: 'receiving.closeException',
    },
  ],
};

const STATUS_META: Record<ReceivingStatus, { en: string; zh: string; tone: V4Tone }> = {
  PENDING: { en: 'Pending Arrival', zh: '待到货', tone: 'neutral' },
  ARRIVED: { en: 'Arrived', zh: '已到货', tone: 'chart2' },
  CHECKING: { en: 'Checking', zh: '验货中', tone: 'primary' },
  RECEIVING: { en: 'Receiving', zh: '收货中', tone: 'primary' },
  COMPLETED: { en: 'Received', zh: '收货完成', tone: 'green' },
  PUTAWAY_PENDING: { en: 'Pending Putaway', zh: '待上架', tone: 'amber' },
  PUTAWAY_PARTIAL: { en: 'Partial Putaway', zh: '部分上架', tone: 'amber' },
  PUTAWAY_COMPLETED: { en: 'Putaway Done', zh: '上架完成', tone: 'green' },
  EXCEPTION: { en: 'Exception', zh: '异常', tone: 'red' },
  EXCEPTION_CLOSED: { en: 'Issue Closed', zh: '异常已关闭', tone: 'neutral' },
};

const fmtDate = (v?: string | null) => (v ? v.replace('T', ' ').slice(0, 19) : '—');

const ReceivingList: React.FC = () => {
  const { tr } = useI18n();
  const navigate = useNavigate();
  const role = useRole();

  const [rows, setRows] = useState<ReceivingItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);

  const [receivingNo, setReceivingNo] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [trackingNo, setTrackingNo] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('');

  const [createOpen, setCreateOpen] = useState(false);
  const [exceptionFor, setExceptionFor] = useState<ReceivingItem | null>(null);

  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailData, setDetailData] = useState<ReceivingDetail | null>(null);

  const fetchReceivings = useCallback(
    async (
      nextPage = page,
      nextPageSize = pageSize,
      filters?: {
        receivingNo?: string;
        customerName?: string;
        trackingNo?: string;
        status?: string;
      },
    ) => {
      const f = filters ?? { receivingNo, customerName, trackingNo, status: statusFilter };
      setLoading(true);
      try {
        const res: any = await request.get('/receiving-orders', {
          params: {
            page: nextPage,
            pageSize: nextPageSize,
            receivingNo: f.receivingNo?.trim() || undefined,
            customerName: f.customerName?.trim() || undefined,
            trackingNo: f.trackingNo?.trim() || undefined,
            status: f.status || undefined,
          },
        });
        const list: ReceivingItem[] = res?.data ?? [];
        setRows(list);
        setTotal(res?.pagination?.total ?? list.length);
      } catch {
        // request.ts interceptor surfaces errors
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, receivingNo, customerName, trackingNo, statusFilter],
  );

  useEffect(() => {
    fetchReceivings(page, pageSize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, statusFilter]);

  const handleSearch = () => {
    setPage(1);
    fetchReceivings(1, pageSize);
  };

  const handleReset = () => {
    setReceivingNo('');
    setCustomerName('');
    setTrackingNo('');
    setStatusFilter('');
    setPage(1);
    fetchReceivings(1, pageSize, { receivingNo: '', customerName: '', trackingNo: '', status: '' });
  };

  const runAction = async (id: string, endpoint: string) => {
    try {
      await request.post(`/receiving-orders/${id}/${endpoint}`);
      message.success(tr('Action completed', '操作成功'));
      fetchReceivings();
    } catch (err) {
      if (isStaleError(err)) fetchReceivings();
    }
  };

  const submitException = async ({ text }: ReasonValues) => {
    if (!exceptionFor) return true;
    try {
      await request.post(`/receiving-orders/${exceptionFor.id}/exception`, { reason: text });
      message.success(
        tr(`${exceptionFor.receivingNo} flagged as exception`, `${exceptionFor.receivingNo} 已标记异常`),
      );
      fetchReceivings();
      return true;
    } catch (err) {
      if (!isStaleError(err)) return false;
      fetchReceivings();
      return true;
    }
  };

  const openDetail = async (id: string) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailData(null);
    try {
      const res: any = await request.get(`/receiving-orders/${id}`);
      setDetailData(res?.data ?? null);
    } catch {
      setDetailData(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const activeCount = rows.filter((r) => ['CHECKING', 'RECEIVING', 'ARRIVED'].includes(r.status)).length;
  const putawayCount = rows.filter((r) => ['PUTAWAY_PENDING', 'PUTAWAY_PARTIAL'].includes(r.status)).length;
  const exceptionCount = rows.filter((r) => r.status === 'EXCEPTION').length;

  const columns: V4Column<ReceivingItem>[] = [
    {
      key: 'receivingNo',
      title: tr('Receiving No', '收货单号'),
      dataIndex: 'receivingNo',
      width: 170,
      sortable: true,
      mono: true,
      render: (row) => (
        <button
          type="button"
          onClick={() => openDetail(row.id)}
          className="border-0 bg-transparent p-0 v4-mono font-semibold text-v4-heading hover:text-v4-primary cursor-pointer text-left"
        >
          {row.receivingNo}
        </button>
      ),
    },
    {
      key: 'customerName',
      title: tr('Customer', '客户名称'),
      dataIndex: 'customerName',
      sortable: true,
      render: (row) => <span className="font-medium text-v4-ink">{row.customerName || '—'}</span>,
    },
    {
      key: 'trackingNo',
      title: tr('Tracking No', '物流单号'),
      dataIndex: 'trackingNo',
      width: 165,
      mono: true,
      render: (row) => <span className="v4-mono text-[12px] text-v4-muted">{row.trackingNo || '—'}</span>,
    },
    {
      key: 'storageType',
      title: tr('Service Line', '业务线'),
      dataIndex: 'storageType',
      width: 115,
      render: (row) => (
        <V4StatusPill
          showDot={false}
          tone={row.storageType === 'FBA' ? 'chart2' : 'neutral'}
          label={row.storageType === 'FBA' ? tr('FBA Transit', 'FBA转运') : tr('Dropship', '一件代发')}
        />
      ),
    },
    {
      key: 'expectedQuantity',
      title: tr('Expected', '预期数量'),
      dataIndex: 'expectedQuantity',
      width: 96,
      align: 'right',
      sortable: true,
      mono: true,
      render: (row) => (
        <span className="v4-mono font-medium text-v4-ink">
          {row.expectedQuantity === null ? tr('Blind', '盲收') : row.expectedQuantity}
        </span>
      ),
    },
    {
      key: 'actualQuantity',
      title: tr('Received', '实收数量'),
      dataIndex: 'actualQuantity',
      width: 96,
      align: 'right',
      sortable: true,
      mono: true,
      render: (row) => (
        <span
          className={`v4-mono font-semibold ${
            row.expectedQuantity !== null && row.actualQuantity < row.expectedQuantity
              ? 'text-v4-amber'
              : 'text-v4-green'
          }`}
        >
          {row.actualQuantity}
        </span>
      ),
    },
    {
      key: 'discrepancyStatus',
      title: tr('Discrepancy', '差异状态'),
      width: 115,
      render: (row) => {
        if (row.discrepancyStatus === 'OPEN') {
          return (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                navigate(`/inbound/discrepancies?receivingOrderId=${row.id}`);
              }}
              className="border-0 bg-transparent p-0 cursor-pointer"
            >
              <V4StatusPill label={tr('Open Issue', '差异待处理')} tone="red" />
            </button>
          );
        }
        if (row.discrepancyStatus === 'RESOLVED') {
          return <V4StatusPill label={tr('Resolved', '差异已闭环')} tone="green" showDot={false} />;
        }
        return <span className="text-[12px] text-v4-muted">—</span>;
      },
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      dataIndex: 'status',
      width: 135,
      sortable: true,
      render: (row) => {
        const meta = STATUS_META[row.status] ?? { en: row.status, zh: row.status, tone: 'neutral' as V4Tone };
        return <V4StatusPill label={tr(meta.en, meta.zh)} tone={meta.tone} />;
      },
    },
    {
      key: 'createdAt',
      title: tr('Created', '创建时间'),
      dataIndex: 'createdAt',
      width: 155,
      sortable: true,
      mono: true,
      render: (row) => <span className="v4-mono text-[12px] text-v4-muted">{fmtDate(row.createdAt)}</span>,
    },
    {
      key: 'ops',
      title: tr('Workflow', '流程操作'),
      width: 210,
      render: (row) => {
        const actions = (ACTIONS[row.status] ?? []).filter((a) => !a.perm || canDoAction(a.perm, role));
        return (
          <div className="flex flex-wrap items-center gap-2.5" onClick={(e) => e.stopPropagation()}>
            {actions.map((a) =>
              a === EXCEPTION ? (
                <button
                  key={a.key}
                  type="button"
                  onClick={() => setExceptionFor(row)}
                  className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-red hover:underline cursor-pointer"
                >
                  {tr(a.en, a.zh)}
                </button>
              ) : (
                <Popconfirm
                  key={a.key}
                  title={tr(`Confirm "${a.en}"?`, `确认执行「${a.zh}」？`)}
                  onConfirm={() => runAction(row.id, a.endpoint)}
                  okText={tr('Confirm', '确认')}
                  cancelText={tr('Cancel', '取消')}
                >
                  <button
                    type="button"
                    className={`border-0 bg-transparent p-0 text-[12px] font-semibold hover:underline cursor-pointer ${
                      a.danger ? 'text-v4-red' : 'text-v4-primary'
                    }`}
                  >
                    {tr(a.en, a.zh)}
                  </button>
                </Popconfirm>
              ),
            )}
            <button
              type="button"
              onClick={() => openDetail(row.id)}
              className="border-0 bg-transparent p-0 text-[12px] font-medium text-v4-muted hover:text-v4-primary cursor-pointer"
            >
              {tr('Details', '详情')}
            </button>
          </div>
        );
      },
    },
  ];

  const getRowActions = (row: ReceivingItem): V4RowActionItem[] => [
    {
      key: 'view',
      label: tr('View Details', '查看详情'),
      onClick: () => openDetail(row.id),
    },
    {
      key: 'print',
      label: tr('Print Barcode', '打印条码'),
      onClick: () => {
        message.info(tr(`Preparing barcode label for ${row.receivingNo}`, `正在准备 ${row.receivingNo} 条码打印`));
      },
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      <V4PageHeader
        title={tr('Receiving Orders', '收货管理')}
        subtitle={tr(
          'Manage inbound receiving manifests, verify arrival, and launch barcode receiving',
          '管理入库收货单据，执行到货验货与扫码入库操作',
        )}
        badge={<V4StatusPill label={`${total} ${tr('orders', '单')}`} tone="primary" showDot={false} />}
        extra={
          <>
            <button
              type="button"
              onClick={() => navigate('/inbound/discrepancies')}
              className="v4-btn-ghost"
            >
              <IconAlert size={15} />
              <span>{tr('Discrepancies', '入库差异工单')}</span>
            </button>
            <Authorized action="receiving.receive">
              <button
                type="button"
                onClick={() => navigate('/inbound/receiving/add')}
                className="v4-btn-ghost"
              >
                <IconPda size={15} />
                <span>{tr('Scan Receiving', '快速扫码收货')}</span>
              </button>
            </Authorized>
            <Authorized action="receiving.create">
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="v4-btn-primary"
              >
                <IconPlus size={15} />
                <span>{tr('New Receiving Order', '新建收货单')}</span>
              </button>
            </Authorized>
          </>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <V4KpiCard
          icon={<IconInbound size={22} />}
          value={total}
          label={tr('Total Matching Orders', '当前筛选单数')}
          tone="primary"
        />
        <V4KpiCard
          icon={<IconPda size={22} />}
          value={activeCount}
          label={tr('Arrived / Receiving (Page)', '本页到货与作业中')}
          tone="chart2"
        />
        <V4KpiCard
          icon={<IconWarehouse size={22} />}
          value={putawayCount}
          label={tr('Awaiting Putaway (Page)', '本页待上架')}
          tone="amber"
          onClick={() => navigate('/inbound/putaway')}
        />
        <V4KpiCard
          icon={<IconAlert size={22} />}
          value={exceptionCount}
          label={tr('Exceptions (Page)', '本页异常单')}
          tone={exceptionCount > 0 ? 'red' : 'green'}
        />
      </div>

      <V4Card
        title={tr('Receiving Queue', '收货单列表')}
        subtitle={tr('Click any receiving number to inspect line items', '点击收货单号可查看明细')}
      >
        <V4FilterBar
          className="mb-4"
          searchValue={receivingNo}
          onSearchChange={setReceivingNo}
          onSearchSubmit={handleSearch}
          searchPlaceholder={tr('Receiving No...', '搜索收货单号…')}
          loading={loading}
          onRefresh={() => fetchReceivings()}
          onReset={handleReset}
          filters={
            <>
              <input
                type="text"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleSearch(); }}
                placeholder={tr('Customer name', '客户名称')}
                className="v4-input w-[160px]"
              />
              <input
                type="text"
                value={trackingNo}
                onChange={(e) => setTrackingNo(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleSearch(); }}
                placeholder={tr('Tracking No', '物流单号')}
                className="v4-input w-[160px]"
              />
              <select
                aria-label={tr('Status filter', '状态筛选')}
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select"
              >
                <option value="">{tr('All Statuses', '全部状态')}</option>
                {(Object.keys(STATUS_META) as ReceivingStatus[]).map((st) => (
                  <option key={st} value={st}>
                    {tr(STATUS_META[st].en, STATUS_META[st].zh)}
                  </option>
                ))}
              </select>
            </>
          }
        />

        <V4DataTable<ReceivingItem>
          columns={columns}
          dataSource={rows}
          rowKey="id"
          loading={loading}
          rowActions={getRowActions}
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

      <CreateReceivingModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onSuccess={() => fetchReceivings()}
      />

      <ReasonModal
        open={!!exceptionFor}
        title={
          exceptionFor
            ? tr(`Flag Exception · ${exceptionFor.receivingNo}`, `标记异常 ${exceptionFor.receivingNo}`)
            : tr('Flag Exception', '标记异常')
        }
        label={tr('Exception Reason', '异常原因')}
        required
        onSubmit={submitException}
        onClose={() => setExceptionFor(null)}
      />

      <Drawer
        title={
          detailData
            ? `${tr('Receiving Order', '收货单')} ${detailData.receivingNo}`
            : tr('Receiving Details', '收货单详情')
        }
        width="min(680px, 100vw)"
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
      >
        {detailLoading ? (
          <div className="py-16 text-center"><Spin /></div>
        ) : !detailData ? (
          <Empty description={tr('No data available', '暂无数据')} />
        ) : (
          <div className="flex flex-col gap-4">
            <Descriptions size="small" column={2} bordered>
              <Descriptions.Item label={tr('Receiving No', '收货单号')}>
                <span className="v4-mono font-semibold">{detailData.receivingNo}</span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Status', '状态')}>
                <V4StatusPill
                  label={tr(
                    STATUS_META[detailData.status]?.en ?? detailData.status,
                    STATUS_META[detailData.status]?.zh ?? detailData.status,
                  )}
                  tone={STATUS_META[detailData.status]?.tone ?? 'neutral'}
                />
              </Descriptions.Item>
              <Descriptions.Item label={tr('Customer', '客户')}>
                {detailData.customer?.name || '—'}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Warehouse', '仓库')}>
                {detailData.warehouse?.code
                  ? `${detailData.warehouse.code}${detailData.warehouse.name ? ` · ${detailData.warehouse.name}` : ''}`
                  : '—'}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Tracking No', '物流单号')}>
                <span className="v4-mono">{detailData.trackingNo || '—'}</span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Service Line', '业务线')}>
                {detailData.storageType === 'FBA' ? tr('FBA Transit', 'FBA转运') : tr('Dropship', '一件代发')}
              </Descriptions.Item>
            </Descriptions>

            <div>
              <div className="text-[13px] font-semibold text-v4-heading mb-2">
                {tr('Line Items', '商品明细')}
              </div>
              <Table
                rowKey="id"
                size="small"
                pagination={false}
                dataSource={detailData.items ?? []}
                columns={[
                  {
                    title: 'SKU',
                    render: (_: any, r: any) => <span className="v4-mono font-semibold">{r.product?.sku || '—'}</span>,
                  },
                  {
                    title: tr('Product', '商品名称'),
                    render: (_: any, r: any) => r.product?.name || '—',
                  },
                  {
                    title: tr('Expected', '预期'),
                    dataIndex: 'expectedQty',
                    width: 85,
                    render: (v: number) => <span className="v4-mono">{v}</span>,
                  },
                  {
                    title: tr('Received', '实收'),
                    dataIndex: 'receivedQty',
                    width: 85,
                    render: (v: number) => <span className="v4-mono font-semibold text-v4-primary">{v}</span>,
                  },
                ]}
              />
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
};

export default ReceivingList;
