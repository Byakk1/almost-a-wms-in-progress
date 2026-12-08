import React, { useEffect, useState } from 'react';
import { Form, Input, InputNumber, Modal, Radio, Select, Space } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';

type Option = { label: string; value: string };

interface Props {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

const CreateReceivingModal: React.FC<Props> = ({ open, onClose, onSuccess }) => {
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);
  const [customers, setCustomers] = useState<Option[]>([]);
  const [warehouses, setWarehouses] = useState<Option[]>([]);
  const [products, setProducts] = useState<Option[]>([]);

  useEffect(() => {
    if (!open) return;
    Promise.all([request.get('/customers', { params: { pageSize: 200 } }), request.get('/warehouses')])
      .then(([c, w]: any[]) => {
        setCustomers((c?.data ?? []).map((x: any) => ({ value: x.id, label: `${x.name}${x.customerCode ? ` (${x.customerCode})` : ''}` })));
        setWarehouses((w?.data ?? []).map((x: any) => ({ value: x.id, label: `${x.code}${x.name ? ` · ${x.name}` : ''}` })));
      })
      .catch(() => { /* request.ts interceptor surfaces errors */ });
  }, [open]);

  // A product belongs to one customer, so the choice follows the customer.
  const onCustomerChange = async (customerId: string) => {
    form.setFieldsValue({ items: [{}] });
    setProducts([]);
    try {
      const res: any = await request.get('/products', { params: { customerId, pageSize: 500 } });
      setProducts((res?.data ?? []).map((x: any) => ({ value: x.id, label: `${x.sku}${x.name ? ` · ${x.name}` : ''}` })));
    } catch {
      // request.ts interceptor surfaces errors
    }
  };

  const submit = async () => {
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      await request.post('/receiving-orders', {
        ...values,
        expectedQuantity: values.items.reduce((s: number, i: { expectedQty: number }) => s + i.expectedQty, 0),
      });
      message.success('收货单已创建');
      onClose();
      onSuccess();
    } catch {
      // request.ts interceptor surfaces errors
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal title="新建收货单" open={open} onOk={submit} confirmLoading={submitting} onCancel={onClose} width={720} destroyOnHidden>
      <Form form={form} layout="vertical" preserve={false} initialValues={{ items: [{}], storageType: 'DROPSHIP' }}>
        <Form.Item name="customerId" label="客户" rules={[{ required: true, message: '请选择客户' }]}>
          <Select aria-label="Customer" showSearch optionFilterProp="label" options={customers} placeholder="选择客户" onChange={onCustomerChange} />
        </Form.Item>
        <Form.Item name="warehouseId" label="海外仓" rules={[{ required: true, message: '请选择仓库' }]}>
          <Select aria-label="Warehouse" showSearch optionFilterProp="label" options={warehouses} placeholder="选择仓库" />
        </Form.Item>
        <Form.Item
          name="storageType"
          label="业务线"
          extra="决定这批货在库期间按哪张仓租价卡计费，建单后不可更改"
          rules={[{ required: true, message: '请选择业务线' }]}
        >
          <Radio.Group
            aria-label="Storage service line"
            options={[{ value: 'DROPSHIP', label: '一件代发' }, { value: 'FBA', label: 'FBA转运' }]}
          />
        </Form.Item>
        <Form.Item name="trackingNo" label="入库物流单号（选填）">
          <Input aria-label="Inbound tracking number" />
        </Form.Item>

        <div className="font-medium mb-2">商品明细</div>
        <Form.List name="items">
          {(fields, { add, remove }) => (
            <div className="flex flex-col gap-2 mb-2">
              {fields.map(({ key, name }) => (
                <Space key={key} align="baseline">
                  <Form.Item name={[name, 'productId']} rules={[{ required: true, message: '选择商品' }]} className="mb-0">
                    <Select aria-label="Product" showSearch optionFilterProp="label" options={products} placeholder="先选客户，再选商品" style={{ width: 380 }} />
                  </Form.Item>
                  <Form.Item name={[name, 'expectedQty']} rules={[{ required: true, message: '数量' }]} className="mb-0">
                    <InputNumber aria-label="Expected quantity" min={1} precision={0} placeholder="预期数量" />
                  </Form.Item>
                  {fields.length > 1 && <a className="text-red-500" onClick={() => remove(name)}>删除</a>}
                </Space>
              ))}
              <a onClick={() => add()}>+ 添加明细行</a>
            </div>
          )}
        </Form.List>
      </Form>
    </Modal>
  );
};

export default CreateReceivingModal;
