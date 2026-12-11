import React, { useCallback, useEffect, useState } from 'react';
import { Empty, Spin } from 'antd';
import { useNavigate } from 'react-router-dom';
import request, { isStaleError } from '../../../utils/request';
import PickPanel from '../components/PickPanel';
import { UI_STALE_NOTE } from '../components/types';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  V4PageHeader,
  V4Card,
  V4StatusPill,
  IconChevronLeft,
  IconPda,
  IconRefresh,
} from '../../../components/v4';

interface QueueRow {
  orderId: string;
  orderNo: string;
  customerName: string;
  status: string;
  lineCount: number;
}

const PickWorkbench: React.FC = () => {
  const { tr } = useI18n();
  const navigate = useNavigate();
  const [queue, setQueue] = useState<QueueRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);

  // Oldest first: the endpoint returns newest first, and orders should not starve.
  const loadQueue = useCallback(async (): Promise<QueueRow[]> => {
    setLoading(true);
    try {
      const res: any = await request.get('/picking-lists');
      const rows: QueueRow[] = [...(res?.data ?? [])].reverse();
      setQueue(rows);
      return rows;
    } catch {
      return [];
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  const open = async (row: QueueRow) => {
    try {
      // An order already PICKING is resumed as-is; start-picking would be refused.
      if (row.status !== 'PICKING') {
        await request.post(`/outbound-orders/${row.orderId}/start-picking`);
      }
      setActiveId(row.orderId);
      await loadQueue();
    } catch (err) {
      if (isStaleError(err)) loadQueue();
    }
  };

  const onStale = () => {
    setActiveId(null);
    message.info(UI_STALE_NOTE);
    loadQueue();
  };

  const onCompleted = async (orderNo: string) => {
    message.success(tr(`${orderNo} picking completed`, `${orderNo} 拣货完成`));
    setActiveId(null);
    const rows = await loadQueue();
    if (rows.length) open(rows[0]);
  };

  return (
    <div className="flex flex-col gap-5">
      <V4PageHeader
        title={tr('Pick Workbench', '拣货操作台')}
        subtitle={tr(
          'Scan and pick queued outbound orders sequentially; auto-advances on completion',
          '按队列逐单扫码拣货，完成后自动进入下一单',
        )}
        badge={<V4StatusPill label={`${queue.length} ${tr('in queue', '单待拣')}`} tone="primary" showDot={false} />}
        extra={
          <>
            <button type="button" onClick={() => loadQueue()} className="v4-btn-ghost">
              <IconRefresh className={loading ? 'animate-spin' : ''} />
              <span>{tr('Refresh', '刷新')}</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/outbound/picking')}
              className="v4-btn-ghost"
            >
              <IconChevronLeft size={15} />
              <span>{tr('Outbound Orders', '返回拣货列表')}</span>
            </button>
          </>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-4">
          <V4Card
            title={tr(`Pick Queue (${queue.length})`, `待拣队列（${queue.length}）`)}
            subtitle={tr('Oldest orders prioritized first', '优先展示最早待拣订单')}
          >
            {loading && queue.length === 0 ? (
              <div className="py-12 text-center">
                <Spin />
              </div>
            ) : queue.length === 0 ? (
              <div className="py-10">
                <Empty description={tr('No orders waiting to be picked', '当前没有待拣订单')} />
              </div>
            ) : (
              <div className="flex flex-col gap-2 max-h-[600px] overflow-y-auto pr-0.5">
                {queue.map((row) => {
                  const isActive = row.orderId === activeId;
                  return (
                    <div
                      key={row.orderId}
                      className={`rounded-[16px] border p-3.5 transition-all flex items-center justify-between gap-3 ${
                        isActive
                          ? 'bg-v4-primary-tint border-v4-primary'
                          : 'bg-v4-elevated border-v4-border hover:border-v4-primary'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <code className="v4-mono text-[12.5px] font-bold text-v4-heading truncate">
                            {row.orderNo}
                          </code>
                          {row.status === 'PICKING' && (
                            <V4StatusPill label={tr('Picking', '拣货中')} tone="primary" />
                          )}
                        </div>
                        <div className="mt-1 text-[12px] text-v4-muted truncate">
                          {row.customerName} · {row.lineCount} {tr('lines', '行')}
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label={`Open ${row.orderNo}`}
                        onClick={() => open(row)}
                        className={
                          isActive
                            ? 'v4-btn-primary h-8 px-3.5 text-[12px] shrink-0'
                            : 'v4-btn-ghost h-8 px-3.5 text-[12px] shrink-0'
                        }
                      >
                        {isActive ? tr('Active', '拣货中') : tr('Pick', '拣货')}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </V4Card>
        </div>

        <div className="lg:col-span-8">
          <V4Card
            title={
              <span className="inline-flex items-center gap-2">
                <IconPda size={18} className="text-v4-primary" />
                <span>{tr('Scan Picking Session', '扫码拣货')}</span>
              </span>
            }
          >
            {activeId ? (
              <PickPanel key={activeId} orderId={activeId} onCompleted={onCompleted} onStale={onStale} />
            ) : (
              <div className="py-16">
                <Empty description={tr('Select an order from the queue to start picking', '从左侧队列选择一单开始拣货')} />
              </div>
            )}
          </V4Card>
        </div>
      </div>
    </div>
  );
};

export default PickWorkbench;
