import React, { useEffect, useState } from 'react';
import { Button, Spin, Table, Tag } from 'antd';
import { CheckCircleOutlined } from '@ant-design/icons';
import request, { isStaleError } from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import OrderScanLine from './OrderScanLine';
import type { OrderDetail, OrderItem } from './types';

interface Props {
  orderId: string;
  onCompleted: (orderNo: string) => void;
  onStale: () => void;
}

const PickPanel: React.FC<Props> = ({ orderId, onCompleted, onStale }) => {
  const canPick = useCan('outbound.pick');
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [completing, setCompleting] = useState(false);

  useEffect(() => {
    let live = true;
    setOrder(null);
    request.get(`/outbound-orders/${orderId}`)
      .then((res: any) => { if (live) setOrder(res?.data ?? null); })
      .catch(() => { /* request.ts interceptor surfaces errors */ });
    return () => { live = false; };
  }, [orderId]);

  if (!order) return <div className="text-center py-10"><Spin /></div>;

  const remaining = order.items.reduce((s, i) => s + Math.max(0, i.requiredQty - i.pickedQty), 0);

  const complete = async () => {
    setCompleting(true);
    try {
      await request.post(`/outbound-orders/${order.id}/complete-picking`);
      onCompleted(order.orderNo);
    } catch (err) {
      if (isStaleError(err)) onStale();
    } finally {
      setCompleting(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="font-medium">{order.orderNo} · {order.customerName}</div>
      <OrderScanLine
        order={order}
        endpoint="pick"
        field="pickedQty"
        verb="拣货"
        disabled={!canPick}
        onScanned={(sku, pickedQty) =>
          setOrder((prev) => prev && { ...prev, items: prev.items.map((i) => (i.sku === sku ? { ...i, pickedQty } : i)) })}
        onStale={onStale}
      />
      <Table<OrderItem>
        dataSource={order.items}
        rowKey="sku"
        size="small"
        pagination={false}
        scroll={{ x: 640 }}
        columns={[
          { title: 'SKU', dataIndex: 'sku', width: 150, render: (v: string) => <code className="code">{v}</code> },
          { title: '商品名称', dataIndex: 'productName', ellipsis: true },
          {
            title: '库位 × 数量',
            width: 220,
            render: (_, r) => (r.allocations ?? []).map((a, idx) => (
              <div key={idx}>
                <code className="code">{a.locationCode ?? '—'}</code> × <span className="wms-mono">{a.qty}</span>
                {a.batchNo ? <span className="text-xs text-wms-ink-muted wms-mono"> · {a.batchNo}</span> : null}
              </div>
            )),
          },
          { title: '需求', dataIndex: 'requiredQty', width: 70 },
          {
            title: '已拣', dataIndex: 'pickedQty', width: 90,
            render: (v: number, r) => (v >= r.requiredQty
              ? <Tag color="success" icon={<CheckCircleOutlined />}>{v}</Tag>
              : <span className="num console-pending-number">{v}</span>),
          },
        ]}
      />
      <Button type="primary" size="large" block loading={completing} disabled={remaining > 0 || !canPick} onClick={complete}>
        {remaining > 0 ? `还差 ${remaining} 件` : '完成拣货'}
      </Button>
    </div>
  );
};

export default PickPanel;
