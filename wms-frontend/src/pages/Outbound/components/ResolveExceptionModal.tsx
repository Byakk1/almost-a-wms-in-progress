import React, { useEffect, useState } from 'react';
import { Form, Input, InputNumber, Modal, Radio } from 'antd';
import request, { isStaleError } from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';

export interface ResolveTarget {
  exceptionId: string;
  orderNo: string | null;
  stage?: string | null;
}

interface Props {
  target: ResolveTarget | null;
  onClose: () => void;
  onChanged: () => void;
}

const ResolveExceptionModal: React.FC<Props> = ({ target, onClose, onChanged }) => {
  const { tr } = useI18n();
  const canCancel = useCan('outbound.cancel');
  const canClaim = useCan('outbound.postShipClaim');
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);
  const isPostShip = target?.stage === 'POST_SHIP';
  const selectedAction = Form.useWatch('action', form);

  const successText: Record<string, string> = {
    RETRY: tr('Returned to Pending Allocation', '已退回待分配'),
    CANCEL: tr('Order cancelled', '订单已取消'),
    RESUME_SHIPPED: tr('Restored to Shipped status', '已恢复为已发货状态'),
    CLAIM_CLOSED: tr('Claim closed', '理赔结案完成'),
    CREATE_RETURN: tr('Return order created and exception closed', '已生成退货单并关闭异常'),
  };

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
          values.action === 'CLAIM_CLOSED' &&
          values.claimAmount !== undefined &&
          values.claimAmount !== null
            ? Number(values.claimAmount)
            : undefined,
        resolution: values.resolution || undefined,
      });
      const retNo = res?.data?.returnNo;
      message.success(
        retNo
          ? tr(`Return order ${retNo} created and exception closed`, `已生成退货单 ${retNo} 并关闭异常`)
          : (successText[values.action] ?? tr('Exception resolved', '异常处理完成')),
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
          ? `${
              isPostShip
                ? tr('Resolve Post-Ship Exception', '发运后异常处理')
                : tr('Resolve Pre-Ship Exception', '发运前异常处理')
            } · ${target.orderNo}`
          : tr('Resolve Exception', '处理异常')
      }
      open={!!target}
      onOk={submit}
      okText={tr('Confirm', '确认')}
      cancelText={tr('Cancel', '取消')}
      confirmLoading={submitting}
      onCancel={onClose}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item
          name="action"
          label={tr('Resolution Action', '处理方式')}
          rules={[{ required: true, message: tr('Please choose a resolution action', '请选择处理方式') }]}
        >
          <Radio.Group className="flex flex-col gap-2">
            {isPostShip ? (
              <>
                <Radio value="RESUME_SHIPPED">
                  {tr('Resume In-Transit (Restore Shipped)', '恢复在途（改回已发货）')}
                </Radio>
                <Radio value="CREATE_RETURN">
                  {tr('Create Return Order (Auto-generate RMA)', '转退货单（自动创建退货预报）')}
                </Radio>
                {canClaim && (
                  <Radio value="CLAIM_CLOSED">
                    {tr('Settle Claim & Close Order', '理赔结案（确认赔付并结单）')}
                  </Radio>
                )}
              </>
            ) : (
              <>
                <Radio value="RETRY">
                  {tr('Retry (Return to Pending Allocation)', '重试（退回待分配）')}
                </Radio>
                {canCancel && <Radio value="CANCEL">{tr('Cancel Order', '取消订单')}</Radio>}
              </>
            )}
          </Radio.Group>
        </Form.Item>
        {isPostShip && selectedAction === 'CLAIM_CLOSED' && (
          <Form.Item name="claimAmount" label={tr('Claim Amount (Optional)', '理赔金额（选填）')}>
            <InputNumber min={0} precision={2} style={{ width: '100%' }} placeholder="0.00" />
          </Form.Item>
        )}
        <Form.Item name="resolution" label={tr('Resolution Notes (Optional)', '处理说明（选填）')}>
          <Input.TextArea rows={3} maxLength={500} showCount />
        </Form.Item>
      </Form>
    </Modal>
  );
};

export default ResolveExceptionModal;
