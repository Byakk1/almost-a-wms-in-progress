import React, { useCallback, useEffect, useState } from 'react';
import { PageContainer } from '@ant-design/pro-components';
import { Button, Card, Empty, Result, Select, Space, theme } from 'antd';
import { ArrowLeftOutlined, ScanOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import request, { isStaleError } from '../../../utils/request';
import PackPanel from '../components/PackPanel';
import { UI_STALE_NOTE } from '../components/types';
import { message } from '../../../utils/feedback';

interface OrderSummary {
  id: string;
  orderNo: string;
  customerName: string;
  status: string;
}

const PackingWorkbench: React.FC = () => {
  const navigate = useNavigate();
  const { token } = theme.useToken();

  const [queue, setQueue] = useState<OrderSummary[]>([]);
  const [activeId, setActiveId] = useState<string | undefined>();
  const [loadingQueue, setLoadingQueue] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  // Packable orders are PICKED (not yet started) plus PACKING (resume a session
  // someone left open). The list endpoint filters one status at a time.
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

  useEffect(() => { loadQueue(); }, [loadQueue]);

  const selectOrder = async (id: string) => {
    const picked = queue.find((o) => o.id === id);
    if (!picked) return;
    try {
      // PICKED -> PACKING. An order already PACKING is resumed as-is, since
      // start-packing would be rejected by the state machine.
      if (picked.status === 'PICKED') await request.post(`/outbound-orders/${id}/start-packing`);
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
      <PageContainer>
        <Result
          status="success"
          title={`${done} 打包完成`}
          subTitle="订单状态已更新为已打包（PACKED），可继续下一单"
          extra={[
            <Button key="next" type="primary" onClick={() => setDone(null)}>打包下一单</Button>,
            <Button key="back" onClick={() => navigate('/outbound/picking')}>返回拣货列表</Button>,
          ]}
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer
      className="console-workstation"
      header={{
        title: '按单打包台',
        subTitle: '选择已拣货订单，逐 SKU 扫码打包，最后称重',
        extra: [
          <Button key="back" icon={<ArrowLeftOutlined />} onClick={() => navigate('/outbound/picking')}>返回拣货列表</Button>,
        ],
      }}
    >
      <div className="flex flex-col gap-4">
        <Card
          title={<Space><ScanOutlined style={{ color: token.colorPrimary }} /><span>选单</span></Space>}
          className="console-scan-panel"
        >
          <span className="console-stage-label">01 / ORDER CONTEXT</span>
          <Select
            aria-label="Select packing order"
            showSearch
            style={{ width: '100%' }}
            size="large"
            placeholder={loadingQueue ? '加载中…' : `选择待打包订单（${queue.length}）`}
            value={activeId}
            onChange={selectOrder}
            loading={loadingQueue}
            optionFilterProp="label"
            options={queue.map((o) => ({
              value: o.id,
              label: `${o.orderNo} · ${o.customerName}${o.status === 'PACKING' ? '（打包中）' : ''}`,
            }))}
          />
        </Card>
        <Card title="02 / SCAN + WEIGH">
          {activeId ? (
            <PackPanel
              key={activeId}
              orderId={activeId}
              onCompleted={(orderNo) => { setActiveId(undefined); setDone(orderNo); loadQueue(); }}
              onStale={onStale}
            />
          ) : (
            <Empty description={queue.length === 0 ? '当前没有「已拣货」订单待打包' : '请先选择一个待打包订单'} />
          )}
        </Card>
      </div>
    </PageContainer>
  );
};

export default PackingWorkbench;
