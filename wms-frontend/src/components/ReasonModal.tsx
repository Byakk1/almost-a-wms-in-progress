import React, { useState } from 'react';
import { Form, Input, Modal, Select } from 'antd';

export interface ReasonValues {
  type?: string;
  text?: string;
}

interface Props {
  open: boolean;
  title: string;
  /** Label of the text box. */
  label: string;
  /** The text may be left empty unless this is set. */
  required?: boolean;
  /** When given, a mandatory choice is shown above the text box. */
  types?: string[];
  typeLabel?: string;
  /** Resolve true to close the dialog; false leaves it open with what was typed. */
  onSubmit: (values: ReasonValues) => Promise<boolean>;
  onClose: () => void;
}

/**
 * One short piece of text from the operator, optionally with a category — the
 * reason for an exception, or how one was resolved. Replaces window.prompt,
 * which cannot validate, cannot be cancelled halfway through two questions, and
 * blocks the whole tab while it is open.
 */
const ReasonModal: React.FC<Props> = ({ open, title, label, required, types, typeLabel = '类型', onSubmit, onClose }) => {
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      const done = await onSubmit({ type: values.type, text: values.text?.trim() || undefined });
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
      okText="确认"
      cancelText="取消"
      confirmLoading={submitting}
      onCancel={onClose}
      maskClosable={false}
      destroyOnHidden
    >
      <Form form={form} name="reason-form" layout="vertical" preserve={false}>
        {types && (
          <Form.Item name="type" label={typeLabel} rules={[{ required: true, message: `请选择${typeLabel}` }]}>
            <Select showSearch options={types.map((t) => ({ value: t, label: t }))} placeholder={`选择${typeLabel}`} />
          </Form.Item>
        )}
        <Form.Item
          name="text"
          label={label}
          rules={required ? [{ required: true, whitespace: true, message: `请填写${label}` }] : []}
        >
          <Input.TextArea rows={3} maxLength={500} showCount autoFocus={!types} />
        </Form.Item>
      </Form>
    </Modal>
  );
};

export default ReasonModal;
