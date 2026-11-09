import React, { useState } from 'react';
import { Form, Input, Modal, Radio, message } from 'antd';
import request, { isStaleError } from '../../../utils/request';
import { useCan } from '../../../router/permissions';

export interface ResolveTarget {
  exceptionId: string;
  orderNo: string | null;
}

interface Props {
  target: ResolveTarget | null;
  onClose: () => void;
  onChanged: () => void; // resolved, or the row turned out to be stale: reload either way
}

const ResolveExceptionModal: React.FC<Props> = ({ target, onClose, onChanged }) => {
  const canCancel = useCan('outbound.cancel');
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    if (!target) return;
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      await request.post(`/outbound-exceptions/${target.exceptionId}/resolve`, {
        action: values.action,
        resolution: values.resolution || undefined,
      });
      message.success(values.action === 'RETRY' ? '已退回待分配' : '订单已取消');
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
      title={target?.orderNo ? `处理异常 ${target.orderNo}` : '处理异常'}
      open={!!target}
      onOk={submit}
      okText="确认"
      confirmLoading={submitting}
      onCancel={onClose}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" preserve={false} initialValues={{ action: 'RETRY' }}>
        <Form.Item name="action" label="处理方式" rules={[{ required: true, message: '请选择处理方式' }]}>
          <Radio.Group>
            <Radio value="RETRY">重试（退回待分配）</Radio>
            {canCancel && <Radio value="CANCEL">取消订单</Radio>}
          </Radio.Group>
        </Form.Item>
        <Form.Item name="resolution" label="处理说明（选填）">
          <Input.TextArea rows={3} maxLength={500} showCount />
        </Form.Item>
      </Form>
    </Modal>
  );
};

export default ResolveExceptionModal;
