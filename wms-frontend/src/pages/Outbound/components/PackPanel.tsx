import React, { useEffect, useState } from 'react';
import { Button, Divider, Form, InputNumber, Space, Spin, Table, Tag } from 'antd';
import { BoxPlotOutlined, CheckCircleOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import request, { isStaleError } from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import OrderScanLine from './OrderScanLine';
import type { OrderDetail, OrderItem } from './types';
import { message } from '../../../utils/feedback';

interface Props {
  orderId: string;
  onCompleted: (orderNo: string) => void;
  onStale: () => void;
}

interface ParcelFields {
  actualWeightKg: number;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
  pieces?: number | null;
}

interface MultiWeightForm {
  packages: ParcelFields[];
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

  const submit = async (values: MultiWeightForm) => {
    const pkgs = values.packages ?? [];
    if (pkgs.length === 0) {
      message.error('请至少填写 1 个包裹');
      return;
    }
    for (let idx = 0; idx < pkgs.length; idx++) {
      const p = pkgs[idx];
      const given = [p.lengthCm, p.widthCm, p.heightCm].filter((v) => v !== undefined && v !== null);
      if (given.length !== 0 && given.length !== 3) {
        message.error(
          pkgs.length > 1
            ? `包裹 #${idx + 1}：长、宽、高需同时填写或同时留空`
            : '长、宽、高需同时填写或同时留空',
        );
        return;
      }
    }

    setSubmitting(true);
    try {
      const body =
        pkgs.length === 1
          ? {
              actualWeightKg: pkgs[0].actualWeightKg,
              ...(pkgs[0].lengthCm != null
                ? { lengthCm: pkgs[0].lengthCm, widthCm: pkgs[0].widthCm, heightCm: pkgs[0].heightCm }
                : {}),
            }
          : {
              packages: pkgs.map((p) => ({
                actualWeightKg: p.actualWeightKg,
                ...(p.lengthCm != null
                  ? { lengthCm: p.lengthCm, widthCm: p.widthCm, heightCm: p.heightCm }
                  : {}),
                ...(p.pieces != null ? { pieces: p.pieces } : {}),
              })),
            };
      await request.post(`/outbound-orders/${order.id}/complete-packing`, body);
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
        <Form<MultiWeightForm> layout="vertical" initialValues={{ packages: [{}] }} onFinish={submit}>
          <Form.List name="packages">
            {(fields, { add, remove }) => (
              <div className="flex flex-col gap-2">
                {fields.map(({ key, name }, index) => (
                  <div key={key} className={fields.length > 1 ? 'p-3 wms-surface-panel' : ''}>
                    {fields.length > 1 && (
                      <div className="flex items-center justify-between mb-2">
                        <span className="font-semibold text-xs text-wms-ink-secondary wms-mono">包裹 #{index + 1}</span>
                        <Button
                          type="text"
                          danger
                          size="small"
                          icon={<DeleteOutlined />}
                          onClick={() => remove(name)}
                        >
                          删除
                        </Button>
                      </div>
                    )}
                    <Space align="start" wrap>
                      <Form.Item
                        name={[name, 'actualWeightKg']}
                        label="包裹实际重量（kg）"
                        rules={[{ required: true, message: '请填写包裹实际重量' }]}
                      >
                        <InputNumber
                          aria-label={index === 0 ? 'Parcel weight' : `Parcel ${index + 1} weight`}
                          autoFocus={index === 0}
                          min={0.001}
                          precision={3}
                          style={{ width: 200 }}
                        />
                      </Form.Item>
                      {fields.length > 1 && (
                        <Form.Item name={[name, 'pieces']} label="箱内件数（选填）">
                          <InputNumber
                            aria-label={`Parcel ${index + 1} pieces`}
                            min={1}
                            precision={0}
                            style={{ width: 120 }}
                          />
                        </Form.Item>
                      )}
                    </Space>
                    <Space align="start" wrap>
                      <Form.Item name={[name, 'lengthCm']} label="长（cm，选填）">
                        <InputNumber
                          aria-label={index === 0 ? 'Parcel length' : `Parcel ${index + 1} length`}
                          min={0.1}
                          precision={1}
                        />
                      </Form.Item>
                      <Form.Item name={[name, 'widthCm']} label="宽（cm，选填）">
                        <InputNumber
                          aria-label={index === 0 ? 'Parcel width' : `Parcel ${index + 1} width`}
                          min={0.1}
                          precision={1}
                        />
                      </Form.Item>
                      <Form.Item name={[name, 'heightCm']} label="高（cm，选填）">
                        <InputNumber
                          aria-label={index === 0 ? 'Parcel height' : `Parcel ${index + 1} height`}
                          min={0.1}
                          precision={1}
                        />
                      </Form.Item>
                    </Space>
                  </div>
                ))}
                <Divider className="my-2" />
                <Button
                  type="dashed"
                  block
                  icon={<PlusOutlined />}
                  disabled={!canPack}
                  onClick={() => add({})}
                >
                  + 添加包裹（一单多箱）
                </Button>
                <Button
                  type="primary"
                  htmlType="submit"
                  size="large"
                  block
                  loading={submitting}
                  disabled={!canPack}
                  icon={<BoxPlotOutlined />}
                  className="mt-2"
                >
                  {fields.length > 1 ? `确认重量并完成打包（${fields.length} 箱）` : '确认重量并完成打包'}
                </Button>
              </div>
            )}
          </Form.List>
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
