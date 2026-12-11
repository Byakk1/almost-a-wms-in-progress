import React, { useCallback, useEffect, useState } from 'react';
import { Descriptions, Drawer, Popconfirm } from 'antd';
import { CopyOutlined } from '@ant-design/icons';
import request from '../../utils/request';
import ReasonModal, { type ReasonValues } from '../../components/ReasonModal';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import {
  V4Card,
  V4DataTable,
  V4FilterBar,
  V4PageHeader,
  V4Segmented,
  V4StatusPill,
  type V4Column,
  type V4Tone,
} from '../../components/v4';

type ExceptionStatus = 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED' | 'CANCELLED';

interface ExceptionCase {
  id: string;
  caseNo: string;
  entityType: string;
  entityId: string;
  entityNo?: string | null;
  type: string;
  severity: string;
  title: string;
  description?: string | null;
  status: ExceptionStatus;
  resolution?: string | null;
  resolvedBy?: string | null;
  resolvedAt?: string | null;
  warehouseId?: string | null;
  customerId?: string | null;
  productId?: string | null;
  locationId?: string | null;
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

// Actions available per status — mirrors the ExceptionCaseService state guards:
// OPEN → start/resolve/cancel; IN_PROGRESS → resolve/cancel; RESOLVED → close/cancel.
// CLOSED / CANCELLED are terminal (no actions).
interface ActionDef {
  key: string;
  enLabel: string;
  zhLabel: string;
  danger?: boolean;
  needsResolution?: boolean;
}

const ACTIONS: Partial<Record<ExceptionStatus, ActionDef[]>> = {
  OPEN: [
    { key: 'start', enLabel: 'Start', zhLabel: '开始处理' },
    { key: 'resolve', enLabel: 'Resolve', zhLabel: '解决', needsResolution: true },
    { key: 'cancel', enLabel: 'Cancel', zhLabel: '取消', danger: true },
  ],
  IN_PROGRESS: [
    { key: 'resolve', enLabel: 'Resolve', zhLabel: '解决', needsResolution: true },
    { key: 'cancel', enLabel: 'Cancel', zhLabel: '取消', danger: true },
  ],
  RESOLVED: [
    { key: 'close', enLabel: 'Close', zhLabel: '关闭' },
    { key: 'cancel', enLabel: 'Cancel', zhLabel: '取消', danger: true },
  ],
};

const SEVERITY_TONE: Record<string, V4Tone> = {
  LOW: 'neutral',
  MEDIUM: 'primary',
  HIGH: 'amber',
  CRITICAL: 'red',
};

const STATUS_TONE: Record<ExceptionStatus, V4Tone> = {
  OPEN: 'red',
  IN_PROGRESS: 'primary',
  RESOLVED: 'green',
  CLOSED: 'neutral',
  CANCELLED: 'neutral',
};

const fmtDate = (v?: string | null) => (v ? v.replace('T', ' ').slice(0, 19) : '—');

const ExceptionCenter: React.FC = () => {
  const { tr } = useI18n();

  const [rows, setRows] = useState<ExceptionCase[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);

  const [typeInput, setTypeInput] = useState('');
  const [appliedType, setAppliedType] = useState('');
  const [entityTypeInput, setEntityTypeInput] = useState('');
  const [appliedEntityType, setAppliedEntityType] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  const [detail, setDetail] = useState<ExceptionCase | null>(null);
  const [resolving, setResolving] = useState<ExceptionCase | null>(null);

  const statusLabel = useCallback(
    (status: ExceptionStatus) => {
      switch (status) {
        case 'OPEN':
          return tr('Open', '待处理');
        case 'IN_PROGRESS':
          return tr('In Progress', '处理中');
        case 'RESOLVED':
          return tr('Resolved', '已解决');
        case 'CLOSED':
          return tr('Closed', '已关闭');
        case 'CANCELLED':
          return tr('Cancelled', '已取消');
        default:
          return status;
      }
    },
    [tr]
  );

  const copyText = (text: string) => {
    navigator.clipboard?.writeText(text);
    message.success(tr(`Copied ${text}`, `已复制 ${text}`));
  };

  const fetchList = useCallback(
    async (
      p = page,
      ps = pageSize,
      st = statusFilter,
      tp = appliedType,
      et = appliedEntityType
    ) => {
      setLoading(true);
      try {
        const res: any = await request.get('/exceptions', {
          params: {
            page: p,
            pageSize: ps,
            status: st !== 'ALL' ? st : undefined,
            type: tp.trim() || undefined,
            entityType: et.trim() || undefined,
          },
        });
        const list: ExceptionCase[] = Array.isArray(res?.data) ? res.data : [];
        setRows(list);
        setTotal(res?.pagination?.total ?? list.length);
      } catch {
        // request.ts interceptor already surfaces the error message
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, statusFilter, appliedType, appliedEntityType]
  );

  useEffect(() => {
    void fetchList(page, pageSize, statusFilter, appliedType, appliedEntityType);
  }, [fetchList, page, pageSize, statusFilter, appliedType, appliedEntityType]);

  const reload = () => {
    void fetchList(page, pageSize, statusFilter, appliedType, appliedEntityType);
  };

  const runAction = async (row: ExceptionCase, key: string, body?: Record<string, unknown>) => {
    try {
      await request.post(`/exceptions/${row.id}/${key}`, body);
      message.success(tr('Action completed', '操作成功'));
      reload();
      return true;
    } catch {
      // request.ts interceptor already surfaces the error message
      return false;
    }
  };

  const submitResolution = async ({ text }: ReasonValues) =>
    resolving ? runAction(resolving, 'resolve', { resolution: text }) : true;

  const columns: V4Column<ExceptionCase>[] = [
    {
      key: 'caseNo',
      title: tr('Case #', '工单号'),
      dataIndex: 'caseNo',
      sortable: true,
      render: (r) => (
        <span className="inline-flex items-center gap-1.5 v4-mono text-[12.5px] font-semibold text-v4-ink">
          <span>{r.caseNo}</span>
          <button
            type="button"
            aria-label={tr('Copy case number', '复制工单号')}
            onClick={(e) => {
              e.stopPropagation();
              copyText(r.caseNo);
            }}
            className="border-0 bg-transparent p-0.5 text-v4-muted hover:text-v4-primary cursor-pointer"
          >
            <CopyOutlined className="text-[11px]" />
          </button>
        </span>
      ),
    },
    {
      key: 'type',
      title: tr('Type', '类型'),
      dataIndex: 'type',
      sortable: true,
      render: (r) => <span className="v4-mono text-[12px] text-v4-ink">{r.type}</span>,
    },
    {
      key: 'severity',
      title: tr('Severity', '严重度'),
      dataIndex: 'severity',
      render: (r) => (
        <V4StatusPill label={r.severity} tone={SEVERITY_TONE[r.severity] ?? 'neutral'} />
      ),
    },
    {
      key: 'title',
      title: tr('Title', '标题'),
      dataIndex: 'title',
      render: (r) => (
        <span className="block max-w-[240px] truncate font-medium text-v4-ink" title={r.title}>
          {r.title}
        </span>
      ),
    },
    {
      key: 'entityType',
      title: tr('Linked Document', '关联单据'),
      dataIndex: 'entityType',
      render: (r) => (
        <span className="v4-mono text-[12px] text-v4-ink">
          {r.entityType}
          {r.entityNo ? ` / ${r.entityNo}` : ''}
        </span>
      ),
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      dataIndex: 'status',
      render: (r) => (
        <V4StatusPill label={statusLabel(r.status)} tone={STATUS_TONE[r.status] ?? 'neutral'} />
      ),
    },
    {
      key: 'createdAt',
      title: tr('Created At', '创建时间'),
      dataIndex: 'createdAt',
      mono: true,
      sortable: true,
      render: (r) => <span className="v4-mono text-[12px] text-v4-muted">{fmtDate(r.createdAt)}</span>,
    },
    {
      key: 'actions',
      title: tr('Actions', '操作'),
      align: 'right',
      render: (row) => {
        const acts = ACTIONS[row.status] ?? [];
        return (
          <div
            className="inline-flex flex-wrap items-center justify-end gap-2.5"
            onClick={(e) => e.stopPropagation()}
          >
            {acts.map((a) => {
              const label = tr(a.enLabel, a.zhLabel);
              if (a.needsResolution) {
                return (
                  <button
                    key={a.key}
                    type="button"
                    onClick={() => setResolving(row)}
                    className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-primary hover:underline cursor-pointer"
                  >
                    {label}
                  </button>
                );
              }
              return (
                <Popconfirm
                  key={a.key}
                  title={tr(`Confirm action "${a.enLabel}"?`, `确认执行「${a.zhLabel}」？`)}
                  onConfirm={() => void runAction(row, a.key)}
                  okText={tr('Confirm', '确认')}
                  cancelText={tr('Cancel', '取消')}
                >
                  <button
                    type="button"
                    className={`border-0 bg-transparent p-0 text-[12px] font-semibold hover:underline cursor-pointer ${
                      a.danger ? 'text-v4-red' : 'text-v4-primary'
                    }`}
                  >
                    {label}
                  </button>
                </Popconfirm>
              );
            })}
            <button
              type="button"
              onClick={() => setDetail(row)}
              className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-muted hover:text-v4-primary hover:underline cursor-pointer"
            >
              {tr('Details', '详情')}
            </button>
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Exception Center', '异常中心')}
        subtitle={tr(
          'Unified cross-document exception tickets: log, investigate, resolve, and close',
          '跨单据的统一异常工单：登记、处理、解决与关闭'
        )}
      />

      <V4Card
        title={tr('Exception Tickets', '异常工单列表')}
        extra={
          <V4Segmented
            value={statusFilter}
            onChange={(val) => {
              setPage(1);
              setStatusFilter(val);
            }}
            options={[
              { value: 'ALL', label: tr('All', '全部') },
              { value: 'OPEN', label: tr('Open', '待处理') },
              { value: 'IN_PROGRESS', label: tr('In Progress', '处理中') },
              { value: 'RESOLVED', label: tr('Resolved', '已解决') },
              { value: 'CLOSED', label: tr('Closed', '已关闭') },
              { value: 'CANCELLED', label: tr('Cancelled', '已取消') },
            ]}
          />
        }
      >
        <V4DataTable
          columns={columns}
          dataSource={rows}
          rowKey="id"
          loading={loading}
          onRowClick={(r) => setDetail(r)}
          emptyText={tr('No exception cases found', '暂无异常工单')}
          toolbar={
            <V4FilterBar
              searchValue={typeInput}
              onSearchChange={setTypeInput}
              onSearchSubmit={() => {
                setPage(1);
                setAppliedType(typeInput);
                setAppliedEntityType(entityTypeInput);
              }}
              searchPlaceholder={tr('Filter by exception type...', '按异常类型搜索…')}
              filters={
                <input
                  type="text"
                  value={entityTypeInput}
                  onChange={(e) => setEntityTypeInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      setPage(1);
                      setAppliedType(typeInput);
                      setAppliedEntityType(entityTypeInput);
                    }
                  }}
                  placeholder={tr('Entity type (e.g. OUTBOUND)...', '关联单据类型…')}
                  className="v4-input w-[200px]"
                />
              }
              onReset={() => {
                setTypeInput('');
                setAppliedType('');
                setEntityTypeInput('');
                setAppliedEntityType('');
                setStatusFilter('ALL');
                setPage(1);
              }}
              onRefresh={reload}
              loading={loading}
            />
          }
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

      <ReasonModal
        open={!!resolving}
        title={
          resolving
            ? tr(`Resolve Exception ${resolving.caseNo}`, `解决异常工单 ${resolving.caseNo}`)
            : tr('Resolve Exception', '解决异常工单')
        }
        label={tr('Resolution / Outcome', '解决方案 / 处理结果')}
        required
        onSubmit={submitResolution}
        onClose={() => setResolving(null)}
      />

      <Drawer
        width={540}
        open={!!detail}
        onClose={() => setDetail(null)}
        title={detail?.caseNo}
      >
        {detail && (
          <Descriptions column={1} bordered size="small">
            <Descriptions.Item label={tr('Title', '标题')}>{detail.title}</Descriptions.Item>
            <Descriptions.Item label={tr('Type', '类型')}>
              <span className="v4-mono">{detail.type}</span>
            </Descriptions.Item>
            <Descriptions.Item label={tr('Severity', '严重度')}>
              <V4StatusPill
                label={detail.severity}
                tone={SEVERITY_TONE[detail.severity] ?? 'neutral'}
              />
            </Descriptions.Item>
            <Descriptions.Item label={tr('Status', '状态')}>
              <V4StatusPill
                label={statusLabel(detail.status)}
                tone={STATUS_TONE[detail.status] ?? 'neutral'}
              />
            </Descriptions.Item>
            <Descriptions.Item label={tr('Linked Document', '关联单据')}>
              <span className="v4-mono">
                {detail.entityType}
                {detail.entityNo ? ` / ${detail.entityNo}` : ''}
              </span>
            </Descriptions.Item>
            <Descriptions.Item label={tr('Description', '描述')}>
              {detail.description || '—'}
            </Descriptions.Item>
            <Descriptions.Item label={tr('Resolution', '解决方案')}>
              {detail.resolution || '—'}
            </Descriptions.Item>
            <Descriptions.Item label={tr('Resolved By', '处理人')}>
              {detail.resolvedBy || '—'}
            </Descriptions.Item>
            <Descriptions.Item label={tr('Resolved At', '解决时间')}>
              <span className="v4-mono">{fmtDate(detail.resolvedAt)}</span>
            </Descriptions.Item>
            <Descriptions.Item label={tr('Created By', '创建人')}>
              {detail.createdBy || '—'}
            </Descriptions.Item>
            <Descriptions.Item label={tr('Created At', '创建时间')}>
              <span className="v4-mono">{fmtDate(detail.createdAt)}</span>
            </Descriptions.Item>
          </Descriptions>
        )}
      </Drawer>
    </div>
  );
};

export default ExceptionCenter;
