import React, { useCallback, useEffect, useState } from 'react';
import { Popconfirm } from 'antd';
import { CheckOutlined, CloseOutlined } from '@ant-design/icons';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useCan } from '../../../router/permissions';
import { useI18n } from '../../../i18n';
import {
  V4Card,
  V4DataTable,
  V4FilterBar,
  V4PageHeader,
  V4Segmented,
  V4StatusPill,
  IconRefresh,
  type V4Column,
  type V4Tone,
} from '../../../components/v4';

interface ReplenishRow {
  id: string;
  taskNo: string;
  status: string;
  requestedQty: number;
  movedQty: number;
  triggerReason?: string;
  product?: { sku: string; name: string };
  fromLocation?: { code: string };
  toLocation?: { code: string; minQty: number; maxQty: number };
  createdAt: string;
}

type StatusFilter = 'ALL' | 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';

const STATUS_META: Record<string, { tone: V4Tone; en: string; zh: string }> = {
  PENDING: { tone: 'amber', en: 'Pending', zh: '待执行' },
  IN_PROGRESS: { tone: 'primary', en: 'In Progress', zh: '执行中' },
  COMPLETED: { tone: 'green', en: 'Completed', zh: '已完成' },
  CANCELLED: { tone: 'neutral', en: 'Cancelled', zh: '已取消' },
};

const ReplenishmentPage: React.FC = () => {
  const { tr } = useI18n();
  const canCancel = useCan('replenishment.cancel');

  const [rows, setRows] = useState<ReplenishRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);

  const loadList = useCallback(
    async (
      targetPage = page,
      targetPageSize = pageSize,
      targetStatus = statusFilter
    ) => {
      setLoading(true);
      try {
        const res: any = await request.get('/replenishment', {
          params: {
            page: targetPage,
            pageSize: targetPageSize,
            status: targetStatus === 'ALL' ? undefined : targetStatus,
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
    [page, pageSize, statusFilter]
  );

  useEffect(() => {
    loadList(page, pageSize, statusFilter);
  }, [loadList, page, pageSize, statusFilter]);

  const handleScan = async () => {
    setScanning(true);
    try {
      const res: any = await request.post('/replenishment/scan-generate', {});
      const d = res?.data;
      message.success(
        tr(
          `Scanned ${d?.scannedPickLocations ?? 0} pick bins, generated ${d?.createdCount ?? 0} replenishment tasks`,
          `扫描 ${d?.scannedPickLocations ?? 0} 个拣货位，生成 ${d?.createdCount ?? 0} 条补货任务`
        )
      );
      loadList(1, pageSize, statusFilter);
      setPage(1);
    } finally {
      setScanning(false);
    }
  };

  const handleExecute = async (id: string) => {
    await request.post(`/replenishment/${id}/execute`, {});
    message.success(
      tr(
        'Replenishment transfer completed and double-entry ledger recorded',
        '补货转移已完成并写入双边库存台账'
      )
    );
    loadList(page, pageSize, statusFilter);
  };

  const handleCancel = async (id: string) => {
    await request.post(`/replenishment/${id}/cancel`, {});
    message.success(tr('Replenishment task cancelled', '补货任务已取消'));
    loadList(page, pageSize, statusFilter);
  };

  const copyText = (val: string) => {
    navigator.clipboard?.writeText(val).then(() => {
      message.success(tr(`Copied ${val}`, `已复制 ${val}`));
    }).catch(() => {});
  };

  const columns: V4Column<ReplenishRow>[] = [
    {
      key: 'taskNo',
      title: tr('Task No', '任务号'),
      dataIndex: 'taskNo',
      sortable: true,
      width: 165,
      render: (r) => (
        <button
          type="button"
          onClick={() => copyText(r.taskNo)}
          title={tr('Click to copy', '点击复制')}
          className="v4-mono border-0 bg-transparent p-0 text-left text-[12.5px] font-semibold text-v4-heading hover:underline cursor-pointer"
        >
          {r.taskNo}
        </button>
      ),
    },
    {
      key: 'product',
      title: tr('SKU / Product', 'SKU / 商品'),
      render: (r) => (
        <div className="min-w-0">
          <span className="v4-mono font-semibold text-v4-heading">
            {r.product?.sku ?? '—'}
          </span>
          {r.product?.name && (
            <span className="text-v4-muted"> · {r.product.name}</span>
          )}
        </div>
      ),
    },
    {
      key: 'path',
      title: tr('Transfer Path (Storage → Pick)', '移库路径（存储 → 拣货）'),
      width: 230,
      render: (r) => (
        <div className="inline-flex items-center gap-2">
          <V4StatusPill
            tone="neutral"
            showDot={false}
            label={<span className="v4-mono">{r.fromLocation?.code ?? '—'}</span>}
          />
          <span className="text-v4-muted font-semibold">→</span>
          <V4StatusPill
            tone="primary"
            showDot={false}
            label={<span className="v4-mono">{r.toLocation?.code ?? '—'}</span>}
          />
        </div>
      ),
    },
    {
      key: 'qty',
      title: tr('Req / Moved', '需求 / 实移'),
      align: 'right',
      width: 120,
      render: (r) => (
        <span className="v4-mono font-semibold text-v4-heading">
          {r.requestedQty} / {r.movedQty}
        </span>
      ),
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      dataIndex: 'status',
      width: 125,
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
      key: 'triggerReason',
      title: tr('Trigger Reason', '触发原因'),
      render: (r) => (
        <div
          className="max-w-[240px] truncate text-v4-muted"
          title={r.triggerReason || undefined}
        >
          {r.triggerReason || '—'}
        </div>
      ),
    },
    {
      key: 'actions',
      title: tr('Actions', '操作'),
      align: 'right',
      width: 195,
      render: (r) =>
        r.status === 'PENDING' || r.status === 'IN_PROGRESS' ? (
          <div className="inline-flex items-center justify-end gap-1.5">
            <Popconfirm
              title={tr(
                'Confirm moving stock from STORAGE bin to PICK bin?',
                '确认从存储位整批移至拣货位？'
              )}
              onConfirm={() => handleExecute(r.id)}
            >
              <button
                type="button"
                className="v4-btn-primary h-7 px-3 text-[11.5px]"
              >
                <CheckOutlined />
                <span>{tr('Execute', '执行移库')}</span>
              </button>
            </Popconfirm>
            {canCancel && (
              <Popconfirm
                title={tr('Cancel this replenishment task?', '确认取消该补货任务？')}
                onConfirm={() => handleCancel(r.id)}
              >
                <button
                  type="button"
                  className="v4-btn-danger h-7 px-2.5 text-[11.5px]"
                >
                  <CloseOutlined />
                  <span>{tr('Cancel', '取消')}</span>
                </button>
              </Popconfirm>
            )}
          </div>
        ) : (
          <span className="text-v4-muted">—</span>
        ),
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Dynamic Replenishment', '动态补货任务')}
        subtitle={tr(
          'Scan PICK bins below minQty and auto-generate FEFO/FIFO transfer tasks from STORAGE bins',
          '扫描拣货位（PICK）低于 minQty 的 SKU，自动从存储位（STORAGE）按 FEFO/FIFO 生成并执行移库补货'
        )}
        extra={
          <button
            type="button"
            disabled={scanning}
            onClick={handleScan}
            className="v4-btn-primary"
          >
            <IconRefresh className={scanning ? 'animate-spin' : ''} />
            <span>
              {tr('Scan & Generate Tasks', '一键扫描生成补货任务')}
            </span>
          </button>
        }
      />

      <V4Card
        title={tr('Replenishment Queue', '补货任务列表')}
        subtitle={tr(
          'Execute pending storage-to-pick transfers or cancel obsolete tasks',
          '按状态筛选并执行待处理的库内移库补货任务'
        )}
      >
        <V4FilterBar
          className="mb-4"
          filters={
            <V4Segmented<StatusFilter>
              value={statusFilter}
              onChange={(val) => {
                setStatusFilter(val);
                setPage(1);
              }}
              options={[
                { value: 'ALL', label: tr('All', '全部') },
                { value: 'PENDING', label: tr('Pending', '待执行') },
                { value: 'IN_PROGRESS', label: tr('In Progress', '执行中') },
                { value: 'COMPLETED', label: tr('Completed', '已完成') },
                { value: 'CANCELLED', label: tr('Cancelled', '已取消') },
              ]}
            />
          }
          onRefresh={() => loadList(page, pageSize, statusFilter)}
          loading={loading}
        />

        <V4DataTable<ReplenishRow>
          columns={columns}
          dataSource={rows}
          rowKey="id"
          loading={loading}
          emptyText={tr('No replenishment tasks found', '暂无补货任务')}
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
    </div>
  );
};

export default ReplenishmentPage;
