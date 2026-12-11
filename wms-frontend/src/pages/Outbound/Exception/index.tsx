import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert } from 'antd';
import { ExportOutlined, WarningOutlined } from '@ant-design/icons';
import request from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import ResolveExceptionModal, { type ResolveTarget } from '../components/ResolveExceptionModal';
import {
  V4PageHeader,
  V4Card,
  V4FilterBar,
  V4DataTable,
  V4StatusPill,
  IconAlert,
  type V4Column,
} from '../../../components/v4';

interface ExceptionItem {
  id: string;
  exceptionNo: string;
  orderNo: string | null;
  stage?: string | null;
  carrier?: string | null;
  trackingNo?: string | null;
  type: string | null;
  reason: string | null;
  status: string;
  resolutionAction?: string | null;
  resolution?: string | null;
  claimAmount?: number | null;
  resolvedAt?: string | null;
  createdAt: string;
}

const fmtDate = (v?: string | null) => (v ? v.replace('T', ' ').slice(0, 19) : '—');

const OutboundException: React.FC = () => {
  const { tr } = useI18n();
  const canResolve = useCan('outbound.exceptionResolve');

  const [allRows, setAllRows] = useState<ExceptionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [resolving, setResolving] = useState<ResolveTarget | null>(null);

  const [keyword, setKeyword] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const actionLabel: Record<string, string> = {
    RETRY: tr('Retry (Pending Allocation)', '重试（待分配）'),
    CANCEL: tr('Order Cancelled', '取消订单'),
    RESUME_SHIPPED: tr('Resumed In-Transit', '恢复在途'),
    CLAIM_CLOSED: tr('Claim Settled', '理赔结案'),
    CREATE_RETURN: tr('Converted to RMA', '转退货单'),
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res: any = await request.get('/outbound-exceptions');
      setAllRows(res?.data ?? []);
    } catch {
      // request.ts interceptor surfaces errors
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const openCount = useMemo(
    () => allRows.filter((r) => r.status === 'OPEN').length,
    [allRows],
  );

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    const t = typeFilter.trim().toLowerCase();
    return allRows.filter((r) => {
      const matchKeyword =
        !q ||
        (r.exceptionNo ?? '').toLowerCase().includes(q) ||
        (r.orderNo ?? '').toLowerCase().includes(q) ||
        (r.trackingNo ?? '').toLowerCase().includes(q);
      const matchType = !t || (r.type ?? '').toLowerCase().includes(t);
      const matchStatus = !statusFilter || r.status === statusFilter;
      return matchKeyword && matchType && matchStatus;
    });
  }, [allRows, keyword, typeFilter, statusFilter]);

  const paged = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, page, pageSize]);

  const handleReset = () => {
    setKeyword('');
    setTypeFilter('');
    setStatusFilter('');
    setPage(1);
  };

  const handleExport = () => {
    if (filtered.length === 0) {
      message.warning(tr('No records to export', '暂无可导出数据'));
      return;
    }
    const header = ['Exception No', 'Order No', 'Stage', 'Type', 'Carrier', 'Tracking No', 'Reason', 'Status', 'Created At'];
    const csvRows = filtered.map((r) =>
      [
        r.exceptionNo,
        r.orderNo ?? '',
        r.stage ?? 'PRE_SHIP',
        r.type ?? '',
        r.carrier ?? '',
        r.trackingNo ?? '',
        (r.reason ?? '').replace(/"/g, '""'),
        r.status,
        r.createdAt,
      ]
        .map((cell) => `"${cell}"`)
        .join(','),
    );
    const blob = new Blob([`\uFEFF${header.join(',')}\n${csvRows.join('\n')}`], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `outbound-exceptions-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    message.success(tr('Exception report exported', '异常报告已导出'));
  };

  const columns: V4Column<ExceptionItem>[] = [
    {
      key: 'exceptionNo',
      title: tr('Exception No', '异常单号'),
      dataIndex: 'exceptionNo',
      width: 170,
      sortable: true,
      mono: true,
      render: (r) => <span className="v4-mono font-semibold text-v4-heading">{r.exceptionNo}</span>,
    },
    {
      key: 'orderNo',
      title: tr('Order No', '关联订单'),
      dataIndex: 'orderNo',
      width: 185,
      sortable: true,
      mono: true,
      render: (r) => <span className="v4-mono text-v4-ink">{r.orderNo || '—'}</span>,
    },
    {
      key: 'type',
      title: tr('Stage / Type', '异常类型'),
      width: 175,
      render: (r) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <V4StatusPill
            showDot={false}
            tone={r.stage === 'POST_SHIP' ? 'chart2' : 'neutral'}
            label={r.stage === 'POST_SHIP' ? tr('Post-Ship', '发运后') : tr('Pre-Ship', '发运前')}
          />
          {r.type && <V4StatusPill showDot={false} tone="amber" label={r.type} />}
        </div>
      ),
    },
    {
      key: 'trackingNo',
      title: tr('Carrier / Tracking', '承运 / 跟踪号'),
      width: 175,
      mono: true,
      render: (r) => (
        <span className="v4-mono text-[12px] text-v4-muted">
          {r.trackingNo ? `${r.carrier ?? ''} ${r.trackingNo}`.trim() : r.carrier || '—'}
        </span>
      ),
    },
    {
      key: 'reason',
      title: tr('Reason', '异常原因'),
      render: (r) => <span className="text-v4-ink">{r.reason || '—'}</span>,
    },
    {
      key: 'status',
      title: tr('Status', '处理状态'),
      dataIndex: 'status',
      width: 110,
      sortable: true,
      render: (r) =>
        r.status === 'OPEN' ? (
          <V4StatusPill label={tr('Open', '待处理')} tone="red" />
        ) : (
          <V4StatusPill label={tr('Resolved', '已解决')} tone="green" />
        ),
    },
    {
      key: 'resolutionAction',
      title: tr('Resolution', '处理结果'),
      width: 185,
      render: (r) => {
        if (!r.resolutionAction) return <span className="text-v4-muted">—</span>;
        const label = actionLabel[r.resolutionAction] ?? r.resolutionAction;
        return r.claimAmount !== null && r.claimAmount !== undefined ? (
          <span className="text-v4-ink">
            {label} ({tr('Claim', '理赔')} <span className="v4-mono">${Number(r.claimAmount).toFixed(2)}</span>)
          </span>
        ) : (
          <span className="text-v4-ink">{label}</span>
        );
      },
    },
    {
      key: 'createdAt',
      title: tr('Reported At', '报告时间'),
      dataIndex: 'createdAt',
      width: 155,
      sortable: true,
      mono: true,
      render: (r) => <span className="v4-mono text-[12px] text-v4-muted">{fmtDate(r.createdAt)}</span>,
    },
    {
      key: 'ops',
      title: tr('Action', '操作'),
      width: 95,
      align: 'right',
      render: (r) =>
        r.status === 'OPEN' && canResolve ? (
          <button
            type="button"
            className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-primary hover:underline cursor-pointer"
            onClick={() => setResolving({ exceptionId: r.id, orderNo: r.orderNo, stage: r.stage })}
          >
            {tr('Resolve', '处理')}
          </button>
        ) : (
          <span className="text-v4-muted">—</span>
        ),
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      <V4PageHeader
        title={tr('Outbound Issues', '出货异常处理')}
        subtitle={tr(
          'Track and resolve fulfillment exceptions logged on outbound orders',
          '出库过程中登记的问题件（由出库单 exception 操作产生）',
        )}
        badge={
          <V4StatusPill
            label={
              openCount > 0
                ? tr(`${openCount} open`, `${openCount} 件待处理`)
                : tr('All clear', '全部已处理')
            }
            tone={openCount > 0 ? 'red' : 'green'}
          />
        }
        extra={
          <button type="button" onClick={handleExport} className="v4-btn-ghost">
            <ExportOutlined />
            <span>{tr('Export Report', '导出报告')}</span>
          </button>
        }
      />

      {openCount > 0 && (
        <Alert
          type="error"
          icon={<WarningOutlined />}
          showIcon
          message={tr(
            `${openCount} open outbound issue(s) require attention.`,
            `当前有 ${openCount} 件待处理的异常问题件，请及时跟进！`,
          )}
        />
      )}

      <V4Card
        title={
          <span className="inline-flex items-center gap-2">
            <IconAlert size={18} className="text-v4-red" />
            <span>{tr('Issue Queue', '问题件列表')}</span>
          </span>
        }
      >
        <V4FilterBar
          className="mb-4"
          searchValue={keyword}
          onSearchChange={(v) => {
            setKeyword(v);
            setPage(1);
          }}
          searchPlaceholder={tr('Exception No / Order No / Tracking...', '搜索异常单号 / 订单号 / 跟踪号…')}
          loading={loading}
          onRefresh={load}
          onReset={handleReset}
          filters={
            <>
              <input
                type="text"
                value={typeFilter}
                onChange={(e) => {
                  setTypeFilter(e.target.value);
                  setPage(1);
                }}
                placeholder={tr('Issue type', '异常类型')}
                className="v4-input w-[150px]"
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
                <option value="OPEN">{tr('Open', '待处理')}</option>
                <option value="RESOLVED">{tr('Resolved', '已解决')}</option>
              </select>
            </>
          }
        />

        <V4DataTable<ExceptionItem>
          columns={columns}
          dataSource={paged}
          rowKey="id"
          loading={loading}
          pagination={{
            current: page,
            pageSize,
            total: filtered.length,
            onChange: (p, ps) => {
              setPage(p);
              setPageSize(ps);
            },
          }}
        />
      </V4Card>

      <ResolveExceptionModal
        target={resolving}
        onClose={() => setResolving(null)}
        onChanged={load}
      />
    </div>
  );
};

export default OutboundException;
