import React, { useEffect, useState } from 'react';
import { Button, Form, InputNumber, Space, Spin, Table, Tag, message } from 'antd';
import { BoxPlotOutlined, CheckCircleOutlined } from '@ant-design/icons';
import request, { isStaleError } from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import OrderScanLine from './OrderScanLine';
import type { OrderDetail, OrderItem } from './types';

interface Props {
  orderId: string;
  onCompleted: (orderNo: string) => void;
  onStale: () => void;
}

interface WeightForm {
  actualWeightKg: number;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
}

const PackPanel: React.FC<Props> = ({ orderId, onCompleted, onStale }) => {
  const canPack = useCan('outbound.pack');
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [weighing, setWeighing] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let live = true;
    setOrder(null);
    request.get(`/outbound-orders/${orderId}`)
      .then((res: any) => {
        if (!live) return;
        const detail: OrderDetail | null = res?.data ?? null;
        setOrder(detail);
        // Everything already packed (a supervisor finishing someone's order): straight to the scale.
        setWeighing(!!detail && detail.items.every((i) => i.packedQty >= i.requiredQty));
      })
      .catch(() => { /* request.ts interceptor surfaces errors */ });
    return () => { live = false; };
  }, [orderId]);

  if (!order) return <div className="text-center py-10"><Spin /></div>;

  const remaining = order.items.reduce((s, i) => s + Math.max(0, i.requiredQty - i.packedQty), 0);

  const submit = async (values: WeightForm) => {
    const given = [values.lengthCm, values.widthCm, values.heightCm].filter((v) => v !== undefined && v !== null);
    if (given.length !== 0 && given.length !== 3) {
      message.error('长、宽、高需同时填写或同时留空');
      return;
    }
    setSubmitting(true);
    try {
      await request.post(`/outbound-orders/${order.id}/complete-packing`, {
        actualWeightKg: values.actualWeightKg,
        ...(given.length === 3 ? { lengthCm: values.lengthCm, widthCm: values.widthCm, heightCm: values.heightCm } : {}),
      });
      onCompleted(order.orderNo);
    } catch (err) {
      if (isStaleError(err)) onStale();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="font-medium">{order.orderNo} · {order.customerName}</div>
      {!weighing && (
        <OrderScanLine
          order={order}
          endpoint="pack"
          field="packedQty"
          verb="打包"
          disabled={!canPack}
          onScanned={(sku, packedQty) =>
            setOrder((prev) => prev && { ...prev, items: prev.items.map((i) => (i.sku === sku ? { ...i, packedQty } : i)) })}
          onStale={onStale}
        />
      )}
      <Table<OrderItem>
        dataSource={order.items}
        rowKey="sku"
        size="small"
        pagination={false}
        scroll={{ x: 620 }}
        columns={[
          { title: 'SKU', dataIndex: 'sku', width: 160, render: (v: string) => <code className="code">{v}</code> },
          { title: '商品名称', dataIndex: 'productName', ellipsis: true },
          { title: '需求', dataIndex: 'requiredQty', width: 80 },
          { title: '已拣', dataIndex: 'pickedQty', width: 80 },
          {
            title: '已打包', dataIndex: 'packedQty', width: 100,
            render: (v: number, r) => (v >= r.requiredQty
              ? <Tag color="success" icon={<CheckCircleOutlined />}>{v}</Tag>
              : <span className="num console-pending-number">{v}</span>),
          },
        ]}
      />
      {weighing ? (
        <Form<WeightForm> layout="vertical" onFinish={submit}>
          <Form.Item name="actualWeightKg" label="包裹实际重量（kg）" rules={[{ required: true, message: '请填写包裹实际重量' }]}>
            <InputNumber aria-label="Parcel weight" autoFocus min={0.001} precision={3} style={{ width: 200 }} />
          </Form.Item>
          <Space align="start" wrap>
            <Form.Item name="lengthCm" label="长（cm，选填）"><InputNumber aria-label="Parcel length" min={0.1} precision={1} /></Form.Item>
            <Form.Item name="widthCm" label="宽（cm，选填）"><InputNumber aria-label="Parcel width" min={0.1} precision={1} /></Form.Item>
            <Form.Item name="heightCm" label="高（cm，选填）"><InputNumber aria-label="Parcel height" min={0.1} precision={1} /></Form.Item>
          </Space>
          <Button type="primary" htmlType="submit" size="large" block loading={submitting} disabled={!canPack} icon={<BoxPlotOutlined />}>
            确认重量并完成打包
          </Button>
        </Form>
      ) : (
        <Button type="primary" size="large" block disabled={remaining > 0 || !canPack} icon={<BoxPlotOutlined />} onClick={() => setWeighing(true)}>
          {remaining > 0 ? `还差 ${remaining} 件` : '完成打包'}
        </Button>
      )}
    </div>
  );
};

export default PackPanel;
