import React, { useCallback, useEffect, useState } from 'react';
import { PageContainer } from '@ant-design/pro-components';
import { Button, Card, Empty, List, Tag } from 'antd';
import { ArrowLeftOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import request, { isStaleError } from '../../../utils/request';
import PickPanel from '../components/PickPanel';
import { UI_STALE_NOTE } from '../components/types';
import { message } from '../../../utils/feedback';

interface QueueRow {
  orderId: string;
  orderNo: string;
  customerName: string;
  status: string;
  lineCount: number;
}

const PickWorkbench: React.FC = () => {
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
      return []; // request.ts interceptor surfaces errors
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadQueue(); }, [loadQueue]);

  const open = async (row: QueueRow) => {
    try {
      // An order already PICKING is resumed as-is; start-picking would be refused.
      if (row.status !== 'PICKING') await request.post(`/outbound-orders/${row.orderId}/start-picking`);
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
    message.success(`${orderNo} 拣货完成`);
    setActiveId(null);
    const rows = await loadQueue();
    if (rows.length) open(rows[0]);
  };

  return (
    <PageContainer
      className="console-workstation"
      header={{
        title: '拣货操作台',
        subTitle: '按队列逐单扫码拣货，完成后自动进入下一单',
        extra: [
          <Button key="back" icon={<ArrowLeftOutlined />} onClick={() => navigate('/outbound/picking')}>返回拣货列表</Button>,
        ],
      }}
    >
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title={`待拣队列（${queue.length}）`} loading={loading && queue.length === 0}>
          <List
            dataSource={queue}
            locale={{ emptyText: '当前没有待拣订单' }}
            renderItem={(row) => (
              <List.Item
                className={row.orderId === activeId ? 'bg-wms-accent-tint px-2 rounded-[4px]' : 'px-2'}
                actions={[
                  <a key="open" aria-label={`Open ${row.orderNo}`} onClick={() => open(row)}>
                    {row.orderId === activeId ? '拣货中' : '拣货'}
                  </a>,
                ]}
              >
                <List.Item.Meta
                  title={<code className="code">{row.orderNo}</code>}
                  description={<>{row.customerName} · {row.lineCount} 行 {row.status === 'PICKING' && <Tag color="processing">拣货中</Tag>}</>}
                />
              </List.Item>
            )}
          />
        </Card>
        <Card className="lg:col-span-2" title="扫码拣货">
          {activeId
            ? <PickPanel key={activeId} orderId={activeId} onCompleted={onCompleted} onStale={onStale} />
            : <Empty description="从左侧队列选择一单开始拣货" />}
        </Card>
      </div>
    </PageContainer>
  );
};

export default PickWorkbench;
