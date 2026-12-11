import React, { useState } from 'react';
import { Form, Input, Modal, Select } from 'antd';
import { useI18n } from '../i18n';

export interface ReasonValues {
  type?: string;
  text?: string;
}

interface Props {
  open: boolean;
  title: string;
  label: string;
  required?: boolean;
  types?: string[];
  typeLabel?: string;
  onSubmit: (values: ReasonValues) => Promise<boolean>;
  onClose: () => void;
}

const ReasonModal: React.FC<Props> = ({
  open,
  title,
  label,
  required,
  types,
  typeLabel,
  onSubmit,
  onClose,
}) => {
  const { tr } = useI18n();
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);
  const resolvedTypeLabel = typeLabel || tr('Category', '类型');

  const submit = async () => {
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      const done = await onSubmit({
        type: values.type,
        text: values.text?.trim() || undefined,
      });
      if (done) onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={title}
      open={open}
      onOk={submit}
      okText={tr('Confirm', '确认')}
      cancelText={tr('Cancel', '取消')}
      confirmLoading={submitting}
      onCancel={onClose}
      maskClosable={false}
      destroyOnHidden
    >
      <Form form={form} name="reason-form" layout="vertical" preserve={false}>
        {types && (
          <Form.Item
            name="type"
            label={resolvedTypeLabel}
            rules={[{ required: true, message: tr(`Please select ${resolvedTypeLabel}`, `请选择${resolvedTypeLabel}`) }]}
          >
            <Select
              showSearch
              options={types.map((t) => ({ value: t, label: t }))}
              placeholder={tr(`Select ${resolvedTypeLabel}`, `选择${resolvedTypeLabel}`)}
            />
          </Form.Item>
        )}
        <Form.Item
          name="text"
          label={label}
          rules={
            required
              ? [{ required: true, whitespace: true, message: tr(`Please enter ${label}`, `请填写${label}`) }]
              : []
          }
        >
          <Input.TextArea rows={3} maxLength={500} showCount autoFocus={!types} />
        </Form.Item>
      </Form>
    </Modal>
  );
};

export default ReasonModal;
