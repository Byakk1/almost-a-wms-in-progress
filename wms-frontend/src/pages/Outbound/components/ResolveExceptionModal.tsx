import React, { useEffect, useState } from 'react';
import { Form, Input, InputNumber, Modal, Radio } from 'antd';
import request, { isStaleError } from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';

export interface ResolveTarget {
  exceptionId: string;
  orderNo: string | null;
  stage?: string | null;
}

interface Props {
  target: ResolveTarget | null;
  onClose: () => void;
  onChanged: () => void; // resolved, or the row turned out to be stale: reload either way
}

const SUCCESS_TEXT: Record<string, string> = {
  RETRY: '已退回待分配',
  CANCEL: '订单已取消',
  RESUME_SHIPPED: '已恢复为已发货状态',
  CLAIM_CLOSED: '理赔结案完成',
  CREATE_RETURN: '已生成退货单并关闭异常',
};

const ResolveExceptionModal: React.FC<Props> = ({ target, onClose, onChanged }) => {
  const canCancel = useCan('outbound.cancel');
  const canClaim = useCan('outbound.postShipClaim');
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);
  const isPostShip = target?.stage === 'POST_SHIP';
  const selectedAction = Form.useWatch('action', form);

  useEffect(() => {
    if (target) {
      form.setFieldsValue({
        action: isPostShip ? 'RESUME_SHIPPED' : 'RETRY',
        claimAmount: undefined,
        resolution: undefined,
      });
    }
  }, [target, isPostShip, form]);

  const submit = async () => {
    if (!target) return;
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      const res: any = await request.post(`/outbound-exceptions/${target.exceptionId}/resolve`, {
        action: values.action,
        claimAmount:
          values.action === 'CLAIM_CLOSED' && values.claimAmount !== undefined && values.claimAmount !== null
            ? Number(values.claimAmount)
            : undefined,
        resolution: values.resolution || undefined,
      });
      const retNo = res?.data?.returnNo;
      message.success(
        retNo ? `已生成退货单 ${retNo} 并关闭异常` : (SUCCESS_TEXT[values.action] ?? '异常处理完成'),
      );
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
      title={
        target?.orderNo
          ? `${isPostShip ? '发运后异常处理' : '发运前异常处理'} ${target.orderNo}`
          : '处理异常'
      }
      open={!!target}
      onOk={submit}
      okText="确认"
      confirmLoading={submitting}
      onCancel={onClose}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item name="action" label="处理方式" rules={[{ required: true, message: '请选择处理方式' }]}>
          <Radio.Group className="flex flex-col gap-2">
            {isPostShip ? (
              <>
                <Radio value="RESUME_SHIPPED">恢复在途（改回已发货）</Radio>
                <Radio value="CREATE_RETURN">转退货单（自动创建退货预报）</Radio>
                {canClaim && <Radio value="CLAIM_CLOSED">理赔结案（确认赔付并结单）</Radio>}
              </>
            ) : (
              <>
                <Radio value="RETRY">重试（退回待分配）</Radio>
                {canCancel && <Radio value="CANCEL">取消订单</Radio>}
              </>
            )}
          </Radio.Group>
        </Form.Item>
        {isPostShip && selectedAction === 'CLAIM_CLOSED' && (
          <Form.Item name="claimAmount" label="理赔金额（选填）">
            <InputNumber min={0} precision={2} style={{ width: '100%' }} placeholder="0.00" />
          </Form.Item>
        )}
        <Form.Item name="resolution" label="处理说明（选填）">
          <Input.TextArea rows={3} maxLength={500} showCount />
        </Form.Item>
      </Form>
    </Modal>
  );
};

export default ResolveExceptionModal;
