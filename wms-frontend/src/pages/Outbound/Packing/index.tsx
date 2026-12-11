import React, { useCallback, useEffect, useState } from 'react';
import { Button, Empty, Result, Select } from 'antd';
import { useNavigate } from 'react-router-dom';
import request, { isStaleError } from '../../../utils/request';
import PackPanel from '../components/PackPanel';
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

interface OrderSummary {
  id: string;
  orderNo: string;
  customerName: string;
  status: string;
}

const PackingWorkbench: React.FC = () => {
  const { tr } = useI18n();
  const navigate = useNavigate();

  const [queue, setQueue] = useState<OrderSummary[]>([]);
  const [activeId, setActiveId] = useState<string | undefined>();
  const [loadingQueue, setLoadingQueue] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const loadQueue = useCallback(async () => {
    setLoadingQueue(true);
    try {
      const [picked, inProgress] = await Promise.all([
        request.get('/outbound-orders', { params: { status: 'PICKED', pageSize: 100 } }),
        request.get('/outbound-orders', { params: { status: 'PACKING', pageSize: 100 } }),
      ]);
      setQueue([...((picked as any)?.data ?? []), ...((inProgress as any)?.data ?? [])]);
    } catch {
      // request.ts interceptor surfaces errors
    } finally {
      setLoadingQueue(false);
    }
  }, []);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  const selectOrder = async (id: string) => {
    const picked = queue.find((o) => o.id === id);
    if (!picked) return;
    try {
      // PICKED -> PACKING. An order already PACKING is resumed as-is.
      if (picked.status === 'PICKED') {
        await request.post(`/outbound-orders/${id}/start-packing`);
      }
      setActiveId(id);
    } catch (err) {
      if (isStaleError(err)) loadQueue();
    }
  };

  const onStale = () => {
    setActiveId(undefined);
    message.info(UI_STALE_NOTE);
    loadQueue();
  };

  if (done) {
    return (
      <div className="flex flex-col gap-5">
        <V4Card>
          <Result
            status="success"
            title={tr(`${done} Packing Completed`, `${done} 打包完成`)}
            subTitle={tr(
              'Order status updated to PACKED. Ready for the next order.',
              '订单状态已更新为已打包（PACKED），可继续下一单',
            )}
            extra={[
              <Button key="next" type="primary" onClick={() => setDone(null)}>
                {tr('Pack Next Order', '打包下一单')}
              </Button>,
              <Button key="back" onClick={() => navigate('/outbound/picking')}>
                {tr('Back to Outbound Orders', '返回拣货列表')}
              </Button>,
            ]}
          />
        </V4Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <V4PageHeader
        title={tr('Packing Bench', '按单打包台')}
        subtitle={tr(
          'Select a picked order, scan SKUs into parcels, and capture weight & dimensions',
          '选择已拣货订单，逐 SKU 扫码打包，最后称重',
        )}
        badge={<V4StatusPill label={`${queue.length} ${tr('ready', '单待打')}`} tone="primary" showDot={false} />}
        extra={
          <>
            <button type="button" onClick={loadQueue} className="v4-btn-ghost">
              <IconRefresh className={loadingQueue ? 'animate-spin' : ''} />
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

      <V4Card
        title={
          <span className="inline-flex items-center gap-2">
            <IconPda size={18} className="text-v4-primary" />
            <span>{tr('01 / Select Order', '01 / 选单')}</span>
          </span>
        }
        subtitle={tr('Orders in PICKED or PACKING status are eligible', '仅展示已拣货或打包中订单')}
      >
        <Select
          aria-label="Select packing order"
          showSearch
          style={{ width: '100%' }}
          size="large"
          placeholder={
            loadingQueue
              ? tr('Loading queue...', '加载中…')
              : tr(`Select order to pack (${queue.length})`, `选择待打包订单（${queue.length}）`)
          }
          value={activeId}
          onChange={selectOrder}
          loading={loadingQueue}
          optionFilterProp="label"
          options={queue.map((o) => ({
            value: o.id,
            label: `${o.orderNo} · ${o.customerName}${o.status === 'PACKING' ? tr(' (In Progress)', '（打包中）') : ''}`,
          }))}
        />
      </V4Card>

      <V4Card
        title={tr('02 / Scan & Weigh', '02 / 扫码与称重')}
        subtitle={tr('Verify all units then record parcel weight and dimensions', '扫描核验商品后录入包裹重量与尺寸')}
      >
        {activeId ? (
          <PackPanel
            key={activeId}
            orderId={activeId}
            onCompleted={(orderNo) => {
              setActiveId(undefined);
              setDone(orderNo);
              loadQueue();
            }}
            onStale={onStale}
          />
        ) : (
          <div className="py-16">
            <Empty
              description={
                queue.length === 0
                  ? tr('No picked orders waiting to be packed', '当前没有「已拣货」订单待打包')
                  : tr('Select an order above to begin packing', '请先选择一个待打包订单')
              }
            />
          </div>
        )}
      </V4Card>
    </div>
  );
};

export default PackingWorkbench;
