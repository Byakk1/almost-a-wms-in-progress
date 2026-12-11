import React, { useCallback, useEffect, useState } from 'react';
import { Input, Modal, Tooltip } from 'antd';
import { CheckCircleOutlined, EditOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useCan } from '../../../router/permissions';
import { useI18n } from '../../../i18n';
import {
  V4PageHeader,
  V4Card,
  V4FilterBar,
  V4DataTable,
  V4StatusPill,
  IconChevronLeft,
  IconAlert,
  type V4Column,
} from '../../../components/v4';

interface DiffItem {
  id: string;
  caseNo: string;
  taskId: string;
  taskNo: string | null;
  receiptNo: string | null;
  warehouseName: string | null;
  sku: string | null;
  productName: string | null;
  locationCode: string | null;
  expectedQty: number;
  actualPutawayQty: number;
  diffQty: number;
  reason: string;
  status: 'PENDING' | 'RESOLVED';
  exceptionStatus: string;
  resolution: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdBy: string | null;
  createdAt: string;
}

const formatTime = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-GB', { hour12: false });
};

const PutawayDiff: React.FC = () => {
  const { tr } = useI18n();
  const navigate = useNavigate();
  const canResolve = useCan('putawayDiff.resolve');

  const [rows, setRows] = useState<DiffItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [total, setTotal] = useState(0);
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const [resolveModal, setResolveModal] = useState<DiffItem | null>(null);
  const [remark, setRemark] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setRemark('');
  }, [resolveModal]);

  const fetchDiffs = useCallback(
    async (
      nextPage = page,
      nextPageSize = pageSize,
      filters?: { keyword?: string; status?: string },
    ) => {
      const f = filters ?? { keyword, status: statusFilter };
      setLoading(true);
      try {
        const res: any = await request.get('/putaway-tasks/diffs', {
          params: {
            page: nextPage,
            pageSize: nextPageSize,
            status: f.status || undefined,
            keyword: f.keyword?.trim() || undefined,
          },
        });
        const list: DiffItem[] = res?.data ?? [];
        setRows(list);
        setTotal(res?.pagination?.total ?? list.length);
      } catch {
        setRows([]);
        setTotal(0);
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, keyword, statusFilter],
  );

  useEffect(() => {
    fetchDiffs(page, pageSize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, statusFilter]);

  const handleSearch = () => {
    setPage(1);
    fetchDiffs(1, pageSize);
  };

  const handleReset = () => {
    setKeyword('');
    setStatusFilter('');
    setPage(1);
    fetchDiffs(1, pageSize, { keyword: '', status: '' });
  };

  const handleResolve = async () => {
    if (!resolveModal) return;
    const trimmed = remark.trim();
    if (!trimmed) {
      message.warning(tr('Please enter reconciliation result and notes', '请输入平账核实结果与备注'));
      return;
    }
    setSubmitting(true);
    try {
      await request.post(`/putaway-tasks/diffs/${resolveModal.id}/resolve`, {
        resolution: trimmed,
      });
      message.success(tr(`Variance ticket ${resolveModal.caseNo} reconciled`, `差异工单 ${resolveModal.caseNo} 已核销平账`));
      setResolveModal(null);
      fetchDiffs();
    } catch {
      // request.ts interceptor surfaces backend error message
    } finally {
      setSubmitting(false);
    }
  };

  const columns: V4Column<DiffItem>[] = [
    {
      key: 'caseNo',
      title: tr('Case No', '异常工单号'),
      dataIndex: 'caseNo',
      width: 155,
      sortable: true,
      mono: true,
      render: (r) => <span className="v4-mono font-semibold text-v4-heading">{r.caseNo}</span>,
    },
    {
      key: 'taskNo',
      title: tr('Task / Receipt', '上架任务 / 收货单'),
      width: 175,
      render: (r) => (
        <div className="leading-tight">
          <div className="v4-mono text-[12px] font-semibold text-v4-ink">{r.taskNo ?? '—'}</div>
          <div className="v4-mono text-[11px] text-v4-muted">{r.receiptNo ?? '—'}</div>
        </div>
      ),
    },
    {
      key: 'sku',
      title: tr('SKU / Product', 'SKU / 商品'),
      width: 165,
      render: (r) => (
        <div className="leading-tight">
          <div className="v4-mono font-medium text-v4-ink">{r.sku ?? '—'}</div>
          <div className="text-[11px] text-v4-muted truncate max-w-[150px]">{r.productName ?? '—'}</div>
        </div>
      ),
    },
    {
      key: 'locationCode',
      title: tr('Bin', '上架库位'),
      width: 105,
      render: (r) =>
        r.locationCode ? (
          <V4StatusPill
            showDot={false}
            tone="neutral"
            label={<span className="v4-mono">{r.locationCode}</span>}
          />
        ) : (
          <span className="text-v4-muted">—</span>
        ),
    },
    {
      key: 'expectedQty',
      title: tr('Expected', '应上架'),
      dataIndex: 'expectedQty',
      width: 82,
      align: 'right',
      mono: true,
    },
    {
      key: 'actualPutawayQty',
      title: tr('Actual', '实上架'),
      dataIndex: 'actualPutawayQty',
      width: 82,
      align: 'right',
      mono: true,
      render: (r) => <span className="v4-mono font-semibold text-v4-ink">{r.actualPutawayQty}</span>,
    },
    {
      key: 'diffQty',
      title: tr('Variance', '差异'),
      dataIndex: 'diffQty',
      width: 85,
      align: 'right',
      sortable: true,
      mono: true,
      render: (r) => {
        const n = Number(r.diffQty ?? 0);
        return (
          <span className={`v4-mono font-bold ${n > 0 ? 'text-v4-primary' : 'text-v4-red'}`}>
            {n > 0 ? `+${n}` : n}
          </span>
        );
      },
    },
    {
      key: 'reason',
      title: tr('Reason', '差异说明'),
      dataIndex: 'reason',
      render: (r) => <span className="text-v4-ink">{r.reason || '—'}</span>,
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      dataIndex: 'status',
      width: 105,
      sortable: true,
      render: (r) =>
        r.status === 'PENDING' ? (
          <V4StatusPill label={tr('Pending', '待复核')} tone="red" />
        ) : (
          <V4StatusPill label={tr('Reconciled', '已平账')} tone="green" />
        ),
    },
    {
      key: 'resolution',
      title: tr('Resolution Note', '平账备注'),
      width: 165,
      render: (r) =>
        r.resolution ? (
          <Tooltip title={`${r.resolution}${r.resolvedBy ? ` (${r.resolvedBy})` : ''}`}>
            <span className="text-[12px] text-v4-muted truncate block max-w-[155px]">{r.resolution}</span>
          </Tooltip>
        ) : (
          <span className="text-v4-muted">—</span>
        ),
    },
    {
      key: 'createdAt',
      title: tr('Reported At', '发生时间'),
      dataIndex: 'createdAt',
      width: 155,
      sortable: true,
      mono: true,
      render: (r) => <span className="v4-mono text-[12px] text-v4-muted">{formatTime(r.createdAt)}</span>,
    },
    {
      key: 'ops',
      title: tr('Action', '操作'),
      width: 115,
      align: 'right',
      render: (record) =>
        record.status === 'PENDING' && canResolve ? (
          <button
            type="button"
            className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-primary hover:underline cursor-pointer inline-flex items-center gap-1"
            onClick={() => setResolveModal(record)}
          >
            <EditOutlined />
            <span>{tr('Reconcile', '平账核销')}</span>
          </button>
        ) : (
          <span className="text-v4-muted">—</span>
        ),
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      <V4PageHeader
        title={tr('Putaway Variances', '上架差异处理')}
        subtitle={tr(
          'Review and reconcile quantity variance tickets generated during putaway',
          '复核差异上架自动生成的数量差异工单（与库存台账实时对齐），由仓管审核平账',
        )}
        badge={<V4StatusPill label={`${total} ${tr('cases', '单')}`} tone="amber" showDot={false} />}
        extra={
          <button
            type="button"
            onClick={() => navigate('/inbound/putaway')}
            className="v4-btn-ghost"
          >
            <IconChevronLeft size={15} />
            <span>{tr('Putaway Bench', '返回上架工作台')}</span>
          </button>
        }
      />

      <V4Card
        title={
          <span className="inline-flex items-center gap-2">
            <IconAlert size={18} className="text-v4-red" />
            <span>{tr('Variance Review Tickets', '差异复核工单')}</span>
          </span>
        }
      >
        <V4FilterBar
          className="mb-4"
          searchValue={keyword}
          onSearchChange={setKeyword}
          onSearchSubmit={handleSearch}
          searchPlaceholder={tr('Case No / Task No / Reason...', '工单号 / 任务号 / 原因…')}
          loading={loading}
          onRefresh={() => fetchDiffs()}
          onReset={handleReset}
          filters={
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
              <option value="PENDING">{tr('Pending Review', '待复核')}</option>
              <option value="RESOLVED">{tr('Reconciled', '已平账')}</option>
            </select>
          }
        />

        <V4DataTable<DiffItem>
          columns={columns}
          dataSource={rows}
          rowKey="id"
          loading={loading}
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

      <Modal
        title={tr('Reconcile Putaway Variance', '上架差异平账核销')}
        open={!!resolveModal}
        confirmLoading={submitting}
        onOk={handleResolve}
        onCancel={() => setResolveModal(null)}
        okText={tr('Confirm Reconciliation', '确认核销')}
        cancelText={tr('Cancel', '取消')}
        okButtonProps={{ icon: <CheckCircleOutlined /> }}
      >
        {resolveModal && (
          <div className="mt-4 flex flex-col gap-3">
            <p className="m-0 text-v4-ink">
              {tr('Case', '工单')}{' '}
              <strong className="v4-mono text-v4-heading">{resolveModal.caseNo}</strong> (
              {tr('Task', '任务')} <strong className="v4-mono">{resolveModal.taskNo ?? '—'}</strong> /{' '}
              {tr('Receipt', '收货单')}{' '}
              <strong className="v4-mono">{resolveModal.receiptNo ?? '—'}</strong>)
            </p>
            <p className="m-0 text-v4-muted">
              SKU <strong className="v4-mono text-v4-ink">{resolveModal.sku ?? '—'}</strong>:{' '}
              {tr('Expected', '计划')} <span className="v4-mono">{resolveModal.expectedQty}</span>,{' '}
              {tr('Actual', '实收')} <span className="v4-mono">{resolveModal.actualPutawayQty}</span>
            </p>
            <div className="flex items-center gap-2">
              <span className="text-v4-muted">{tr('Variance', '差异数量')}:</span>
              <V4StatusPill
                showDot={false}
                tone={resolveModal.diffQty > 0 ? 'primary' : 'red'}
                label={
                  <span className="v4-mono text-[13px]">
                    {resolveModal.diffQty > 0
                      ? tr(`Overage +${resolveModal.diffQty}`, `盘盈 +${resolveModal.diffQty}`)
                      : tr(`Shortage ${resolveModal.diffQty}`, `盘亏 ${resolveModal.diffQty}`)}
                  </span>
                }
              />
            </div>
            <Input.TextArea
              rows={3}
              maxLength={500}
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
              placeholder={tr(
                'Enter reconciliation notes (e.g., customer notified of shortage and claim logged)...',
                '请输入复核结果及平账说明（如：已向客户确认短少并登记理赔）…',
              )}
            />
          </div>
        )}
      </Modal>
    </div>
  );
};

export default PutawayDiff;
