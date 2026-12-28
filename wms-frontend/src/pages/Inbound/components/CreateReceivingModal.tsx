import React, { useCallback, useEffect, useState } from 'react';
import { Form, Input, InputNumber, Modal, Radio, Select, Space, Switch } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { useSystemModules } from '../../../contexts/SystemModulesContext';

type Option = { label: string; value: string };

interface Props {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

const CreateReceivingModal: React.FC<Props> = ({ open, onClose, onSuccess }) => {
  const { tr } = useI18n();
  const { billingEnabled, fbaTransitEnabled, defaultCustomerId } = useSystemModules();
  const hideCustomerField = !billingEnabled && Boolean(defaultCustomerId);
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);
  const [customers, setCustomers] = useState<Option[]>([]);
  const [warehouses, setWarehouses] = useState<Option[]>([]);
  const [products, setProducts] = useState<Option[]>([]);

  // A product belongs to one customer, so the choice follows the customer.
  const onCustomerChange = useCallback(async (customerId: string) => {
    form.setFieldsValue({ items: [{}] });
    setProducts([]);
    try {
      const res: any = await request.get('/products', { params: { customerId, pageSize: 500 } });
      setProducts(
        (res?.data ?? []).map((x: any) => ({
          value: x.id,
          label: `${x.sku}${x.name ? ` · ${x.name}` : ''}`,
        })),
      );
    } catch {
      // request.ts interceptor surfaces errors
    }
  }, [form]);

  useEffect(() => {
    if (!open) return;
    const reqs: Promise<any>[] = [request.get('/warehouses')];
    if (!hideCustomerField) {
      reqs.push(request.get('/customers', { params: { pageSize: 200 } }));
    }
    Promise.all(reqs)
      .then(([w, c]: any[]) => {
        if (c) {
          setCustomers(
            (c?.data ?? []).map((x: any) => ({
              value: x.id,
              label: `${x.name}${x.customerCode ? ` (${x.customerCode})` : ''}`,
            })),
          );
        }
        setWarehouses(
          (w?.data ?? []).map((x: any) => ({
            value: x.id,
            label: `${x.code}${x.name ? ` · ${x.name}` : ''}`,
          })),
        );
      })
      .catch(() => {
        /* request.ts interceptor surfaces errors */
      });

    if (hideCustomerField && defaultCustomerId) {
      form.setFieldsValue({ customerId: defaultCustomerId });
      void onCustomerChange(defaultCustomerId);
    }
  }, [open, hideCustomerField, defaultCustomerId, form, onCustomerChange]);

  const submit = async () => {
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      await request.post('/receiving-orders', {
        ...values,
        expectedQuantity: values.items.reduce(
          (s: number, i: { expectedQty: number }) => s + i.expectedQty,
          0,
        ),
      });
      message.success(tr('Receiving order created', '收货单已创建'));
      onClose();
      onSuccess();
    } catch {
      // request.ts interceptor surfaces errors
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={tr('New Receiving Order', '新建收货单')}
      open={open}
      onOk={submit}
      confirmLoading={submitting}
      onCancel={onClose}
      okText={tr('Create Order', '创建收货单')}
      cancelText={tr('Cancel', '取消')}
      width={720}
      destroyOnHidden
    >
      <Form
        form={form}
        layout="vertical"
        preserve={false}
        initialValues={{ items: [{}], storageType: 'DROPSHIP', arrivalType: 'PARCEL', blindReceipt: false }}
      >
        <Form.Item
          name="customerId"
          label={tr('Customer', '客户')}
          hidden={hideCustomerField}
          rules={hideCustomerField ? [] : [{ required: true, message: tr('Please select a customer', '请选择客户') }]}
        >
          <Select
            aria-label="Customer"
            showSearch
            optionFilterProp="label"
            options={customers}
            placeholder={tr('Select customer', '选择客户')}
            onChange={onCustomerChange}
          />
        </Form.Item>
        <Form.Item
          name="warehouseId"
          label={tr('Warehouse', '海外仓')}
          rules={[{ required: true, message: tr('Please select a warehouse', '请选择仓库') }]}
        >
          <Select
            aria-label="Warehouse"
            showSearch
            optionFilterProp="label"
            options={warehouses}
            placeholder={tr('Select warehouse', '选择仓库')}
          />
        </Form.Item>
        <Form.Item
          name="storageType"
          label={tr('Service Line', '业务线')}
          hidden={!billingEnabled && !fbaTransitEnabled}
          extra={tr(
            'Determines storage billing rate card for this batch; immutable after creation',
            '决定这批货在库期间按哪张仓租价卡计费，建单后不可更改',
          )}
          rules={[{ required: true, message: tr('Please select service line', '请选择业务线') }]}
        >
          <Radio.Group
            aria-label="Storage service line"
            options={[
              { value: 'DROPSHIP', label: tr('Dropship', '一件代发') },
              { value: 'FBA', label: tr('FBA Transit', 'FBA转运') },
            ]}
          />
        </Form.Item>
        <div className="grid grid-cols-3 gap-3">
          <Form.Item
            name="arrivalType"
            label={tr('Arrival Mode (Billing)', '到货方式（拆柜/托盘计费）')}
          >
            <Select
              options={[
                { value: 'PARCEL', label: tr('Parcel / Loose', '快递散箱') },
                { value: 'PALLETIZED', label: tr('Palletized LTL', '打托卡派') },
                { value: 'CONTAINER_20GP_FLOOR', label: tr('20GP Floor-Loaded', '20GP 散货整柜') },
                { value: 'CONTAINER_40HQ_FLOOR', label: tr('40HQ Floor-Loaded', '40HQ 散货整柜') },
                { value: 'CONTAINER_45HQ_FLOOR', label: tr('45HQ Floor-Loaded', '45HQ 散货整柜') },
                { value: 'CONTAINER_PALLETIZED', label: tr('Palletized Container', '打托整柜') },
              ]}
            />
          </Form.Item>
          <Form.Item name="palletCount" label={tr('Pallet Count', '托盘数（选填）')}>
            <InputNumber min={0} precision={0} style={{ width: '100%' }} placeholder="0" />
          </Form.Item>
          <Form.Item name="cartonCount" label={tr('Carton Count', '外箱数（选填）')}>
            <InputNumber min={0} precision={0} style={{ width: '100%' }} placeholder="0" />
          </Form.Item>
        </div>
        <Form.Item name="trackingNo" label={tr('Inbound Tracking No (Optional)', '入库物流单号（选填）')}>
          <Input aria-label="Inbound tracking number" placeholder={tr('Optional carrier tracking number', '选填物流单号')} />
        </Form.Item>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Form.Item name="containerNo" label={tr('Container No', '柜号（选填）')}>
            <Input placeholder="MSCU1234567" className="v4-mono" />
          </Form.Item>
          <Form.Item name="sealNo" label={tr('Seal No', '封条号（选填）')}>
            <Input placeholder="SEAL-9988" className="v4-mono" />
          </Form.Item>
          <Form.Item name="externalAsnNo" label={tr('External ASN No', '客户外部 ASN 号（选填）')}>
            <Input placeholder="ASN-2026-001" className="v4-mono" />
          </Form.Item>
        </div>

        <Form.Item
          name="blindReceipt"
          valuePropName="checked"
          label={tr('Blind Receiving Mode', '盲收模式（隐藏操作员预期数量）')}
          extra={tr(
            'Hides expected quantities from dock operators so physical counts are recorded independently',
            '开启后收货员端将隐藏预期数量，确保实点数真实独立',
          )}
        >
          <Switch />
        </Form.Item>

        <div className="text-[13px] font-semibold text-v4-heading mb-2">
          {tr('Line Items', '商品明细')}
        </div>
        <Form.List name="items">
          {(fields, { add, remove }) => (
            <div className="flex flex-col gap-2 mb-2">
              {fields.map(({ key, name }) => (
                <Space key={key} align="baseline">
                  <Form.Item
                    name={[name, 'productId']}
                    rules={[{ required: true, message: tr('Select product', '选择商品') }]}
                    className="mb-0"
                  >
                    <Select
                      aria-label="Product"
                      showSearch
                      optionFilterProp="label"
                      options={products}
                      placeholder={tr('Select customer first, then product', '先选客户，再选商品')}
                      style={{ width: 380 }}
                    />
                  </Form.Item>
                  <Form.Item
                    name={[name, 'expectedQty']}
                    rules={[{ required: true, message: tr('Qty', '数量') }]}
                    className="mb-0"
                  >
                    <InputNumber
                      aria-label="Expected quantity"
                      min={1}
                      precision={0}
                      placeholder={tr('Expected Qty', '预期数量')}
                    />
                  </Form.Item>
                  {fields.length > 1 && (
                    <button
                      type="button"
                      className="border-0 bg-transparent p-0 text-[12.5px] font-semibold text-v4-red hover:underline cursor-pointer"
                      onClick={() => remove(name)}
                    >
                      {tr('Remove', '删除')}
                    </button>
                  )}
                </Space>
              ))}
              <button
                type="button"
                onClick={() => add()}
                className="self-start border-0 bg-transparent p-0 text-[12.5px] font-semibold text-v4-primary hover:underline cursor-pointer"
              >
                + {tr('Add Line Item', '添加明细行')}
              </button>
            </div>
          )}
        </Form.List>
      </Form>
    </Modal>
  );
};

export default CreateReceivingModal;
