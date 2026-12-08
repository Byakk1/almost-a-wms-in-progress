import React, { useEffect, useState } from 'react';
import { Form, Input, Modal, Select } from 'antd';
import request, { isStaleError } from '../../../utils/request';
import { message } from '../../../utils/feedback';

export interface ShipTarget {
  id: string;
  orderNo: string;
  carrier?: string | null;
  trackingNo?: string | null;
}

interface Props {
  order: ShipTarget | null;
  onClose: () => void;
  onChanged: () => void; // shipped, or the row turned out to be stale: reload either way
}

const ShipModal: React.FC<Props> = ({ order, onClose, onChanged }) => {
  const [form] = Form.useForm();
  const [carriers, setCarriers] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!order) return;
    request.get('/outbound-orders/carriers')
      .then((res: any) => setCarriers(res?.data ?? []))
      .catch(() => { /* request.ts interceptor surfaces errors */ });
  }, [order]);

  // An imported carrier may not be on the list; it still has to display.
  const options = [...new Set([...carriers, ...(order?.carrier ? [order.carrier] : [])])]
    .map((c) => ({ value: c, label: c }));

  const submit = async () => {
    if (!order) return;
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      // An unchanged stored carrier is not sent: the server checks every carrier it
      // receives against the list, and an imported one may legitimately be off it.
      await request.post(`/outbound-orders/${order.id}/ship`, {
        carrier: values.carrier === order.carrier ? undefined : values.carrier,
        trackingNo: values.trackingNo,
      });
      message.success(`${order.orderNo} 已发货`);
      onClose();
      onChanged();
    } catch (err) {
      if (isStaleError(err)) {
        onClose();
        onChanged();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={order ? `签出发货 ${order.orderNo}` : '签出发货'}
      open={!!order}
      onOk={submit}
      okText="确认发货"
      confirmLoading={submitting}
      onCancel={onClose}
      destroyOnHidden
    >
      <Form
        form={form}
        layout="vertical"
        preserve={false}
        initialValues={{ carrier: order?.carrier ?? undefined, trackingNo: order?.trackingNo ?? undefined }}
      >
        <Form.Item name="carrier" label="承运商" rules={[{ required: true, message: '请选择承运商' }]}>
          <Select aria-label="Carrier" showSearch options={options} placeholder="选择承运商" />
        </Form.Item>
        <Form.Item name="trackingNo" label="跟踪号" rules={[{ required: true, whitespace: true, message: '请填写跟踪号' }]}>
          <Input aria-label="Tracking number" placeholder="扫描 / 输入跟踪号" />
        </Form.Item>
      </Form>
    </Modal>
  );
};

export default ShipModal;
