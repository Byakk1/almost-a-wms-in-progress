import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, Modal, Select, Space, Table, Tag } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { V4Card, V4PageHeader, V4Segmented } from '../../../components/v4';

const CustomerPricingPage: React.FC = () => {
  const { tr } = useI18n();
  const [tab, setTab] = useState<'packages' | 'quotes'>('packages');
  const [packages, setPackages] = useState<any[]>([]);
  const [quotes, setQuotes] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [rateCards, setRateCards] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const [pkgModalOpen, setPkgModalOpen] = useState(false);
  const [assignPkg, setAssignPkg] = useState<any | null>(null);
  const [quoteModalOpen, setQuoteModalOpen] = useState(false);
  const [pkgForm] = Form.useForm();
  const [assignForm] = Form.useForm();
  const [quoteForm] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [p, q, c, rc]: any[] = await Promise.all([
        request.get('/finance-ops/price-packages'),
        request.get('/finance-ops/quotes'),
        request.get('/customers', { params: { pageSize: 200 } }),
        request.get('/rate-cards', { params: { status: 'ACTIVE', pageSize: 200 } }),
      ]);
      setPackages(Array.isArray(p?.data) ? p.data : []);
      setQuotes(Array.isArray(q?.data) ? q.data : []);
      setCustomers(Array.isArray(c?.data) ? c.data : []);
      setRateCards(Array.isArray(rc?.data) ? rc.data : []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreatePackage = async () => {
    const v = await pkgForm.validateFields();
    await request.post('/finance-ops/price-packages', v);
    message.success(tr('Price package created', '价格套餐已创建'));
    setPkgModalOpen(false);
    pkgForm.resetFields();
    void loadAll();
  };

  const handleAssignPackage = async () => {
    if (!assignPkg) return;
    const v = await assignForm.validateFields();
    const res: any = await request.post(`/finance-ops/price-packages/${assignPkg.id}/assign`, v);
    message.success(
      tr(
        `Assigned ${res?.data?.assigned ?? 0} active rate cards to customer`,
        `已为客户批量绑定 ${res?.data?.assigned ?? 0} 张启用价卡`,
      ),
    );
    setAssignPkg(null);
    assignForm.resetFields();
  };

  const handleCreateQuote = async () => {
    const v = await quoteForm.validateFields();
    const res: any = await request.post('/finance-ops/quotes', v);
    message.success(tr(`Quote ${res?.data?.quoteNo} generated`, `单票报价单 ${res?.data?.quoteNo} 已生成`));
    setQuoteModalOpen(false);
    quoteForm.resetFields();
    void loadAll();
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Customer Pricing, Packages & Quotes', '客户定价、套餐与单票报价')}
        subtitle={tr(
          'Bundle commercial rate cards into reusable customer packages and generate auditable single-order freight quotes with live fuel surcharge.',
          '组合商业价卡为客户价格套餐，并结合实时燃油费率生成可追溯的单票正式报价单。',
        )}
        extra={
          <Space>
            <Button type="primary" onClick={() => setQuoteModalOpen(true)}>
              {tr('+ Generate Quote', '+ 生成单票报价')}
            </Button>
            <Button onClick={() => setPkgModalOpen(true)}>
              {tr('+ New Price Package', '+ 新建价格套餐')}
            </Button>
          </Space>
        }
      />

      <V4Card>
        <div className="mb-4">
          <V4Segmented
            value={tab}
            onChange={(v) => setTab(v as 'packages' | 'quotes')}
            options={[
              { value: 'packages', label: `${tr('Price Packages', '价格套餐')} (${packages.length})` },
              { value: 'quotes', label: `${tr('Formal Quotes', '单票报价单')} (${quotes.length})` },
            ]}
          />
        </div>

        {tab === 'packages' ? (
          <Table<any>
            rowKey="id"
            scroll={{ x: 'max-content' }}
            loading={loading}
            dataSource={packages}
            columns={[
              { title: tr('Code', '套餐编码'), dataIndex: 'code', width: 150, render: (v) => <Tag color="blue">{v}</Tag> },
              { title: tr('Package Name', '套餐名称'), dataIndex: 'name' },
              {
                title: tr('Default Discount', '默认折扣系数'),
                dataIndex: 'defaultDiscountRatio',
                width: 140,
                render: (v) => `${(Number(v) * 100).toFixed(1)}% (${Number(v).toFixed(3)})`,
              },
              {
                title: tr('Bundled Cards', '包含价卡数'),
                width: 120,
                render: (_, r) => (r.rateCardIds ?? []).length,
              },
              { title: tr('Description', '说明'), dataIndex: 'description', render: (v) => v || '—' },
              {
                title: tr('Actions', '操作'),
                width: 170,
                render: (_, r) => (
                  <Button
                    size="small"
                    type="link"
                    onClick={() => {
                      setAssignPkg(r);
                      assignForm.setFieldsValue({ discountRatio: Number(r.defaultDiscountRatio) });
                    }}
                  >
                    {tr('Assign to Customer', '应用给客户')}
                  </Button>
                ),
              },
            ]}
          />
        ) : (
          <Table<any>
            rowKey="id"
            scroll={{ x: 'max-content' }}
            loading={loading}
            dataSource={quotes}
            columns={[
              { title: tr('Quote No.', '报价单号'), dataIndex: 'quoteNo', width: 165 },
              {
                title: tr('Customer', '客户'),
                render: (_, r) => (r.customer ? `${r.customer.code} · ${r.customer.name}` : tr('Walk-in / Prospect', '潜在客户')),
              },
              { title: tr('Carrier', '承运商'), dataIndex: 'carrier', width: 120 },
              { title: tr('Destination', '目的地邮编'), dataIndex: 'destination', width: 120 },
              { title: tr('Weight (kg)', '重量 (kg)'), dataIndex: 'weightKg', width: 100, render: (v) => Number(v).toFixed(2) },
              { title: tr('Base Freight', '基础运费'), dataIndex: 'baseAmount', width: 115, render: (v, r) => `${Number(v).toFixed(2)} ${r.currency}` },
              {
                title: tr('Fuel', '燃油附加'),
                width: 140,
                render: (_, r) => `${Number(r.fuelAmount).toFixed(2)} (${Number(r.fuelRatePct).toFixed(1)}%)`,
              },
              {
                title: tr('Total Quote', '报价合计'),
                dataIndex: 'totalAmount',
                width: 130,
                render: (v, r) => <strong className="text-emerald-600">{Number(v).toFixed(2)} {r.currency}</strong>,
              },
              { title: tr('Status', '状态'), dataIndex: 'status', width: 95, render: (v) => <Tag color="green">{v}</Tag> },
            ]}
          />
        )}
      </V4Card>

      <Modal title={tr('New Price Package', '新建价格套餐')} open={pkgModalOpen} onOk={handleCreatePackage} onCancel={() => setPkgModalOpen(false)}>
        <Form form={pkgForm} layout="vertical">
          <Form.Item name="code" label={tr('Code', '套餐编码')} rules={[{ required: true }]}>
            <Input placeholder="VIP_GOLD_2026" />
          </Form.Item>
          <Form.Item name="name" label={tr('Name', '套餐名称')} rules={[{ required: true }]}>
            <Input placeholder="VIP Gold Fulfillment & Shipping" />
          </Form.Item>
          <Form.Item name="defaultDiscountRatio" label={tr('Discount Ratio (0.70 - 1.00)', '默认折扣系数 (0.70-1.00)')} initialValue={0.95}>
            <InputNumber min={0.7} max={1} step={0.01} className="w-full" />
          </Form.Item>
          <Form.Item name="rateCardIds" label={tr('Active Rate Cards', '绑定启用价卡')}>
            <Select
              mode="multiple"
              optionFilterProp="label"
              options={rateCards.map((c) => ({ value: c.id, label: `${c.name} (${c.type})` }))}
            />
          </Form.Item>
          <Form.Item name="description" label={tr('Description', '说明')}>
            <Input.TextArea rows={2} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={tr('Assign Package to Customer', '将价格套餐应用给客户')}
        open={Boolean(assignPkg)}
        onOk={handleAssignPackage}
        onCancel={() => setAssignPkg(null)}
      >
        <Form form={assignForm} layout="vertical">
          <Form.Item name="customerId" label={tr('Customer', '目标客户')} rules={[{ required: true }]}>
            <Select
              showSearch
              optionFilterProp="label"
              options={customers.map((c) => ({ value: c.id, label: `${c.customerCode} · ${c.name}` }))}
            />
          </Form.Item>
          <Form.Item name="discountRatio" label={tr('Contract Discount Ratio (0.70 - 1.00)', '合同折扣系数 (0.70-1.00)')}>
            <InputNumber min={0.7} max={1} step={0.01} className="w-full" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal title={tr('Generate Formal Freight Quote', '生成单票正式报价单')} open={quoteModalOpen} onOk={handleCreateQuote} onCancel={() => setQuoteModalOpen(false)}>
        <Form form={quoteForm} layout="vertical">
          <Form.Item name="customerId" label={tr('Customer (Optional)', '客户（可选）')}>
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              options={customers.map((c) => ({ value: c.id, label: `${c.customerCode} · ${c.name}` }))}
            />
          </Form.Item>
          <Form.Item name="carrier" label={tr('Carrier', '承运商')} rules={[{ required: true }]}>
            <Input placeholder="Canada Post / UPS / FedEx" />
          </Form.Item>
          <Form.Item name="destination" label={tr('Destination Postcode', '目的地邮编')} rules={[{ required: true }]}>
            <Input placeholder="M5V 2T6" />
          </Form.Item>
          <Form.Item name="weightKg" label={tr('Actual Weight (kg)', '实重 (kg)')} rules={[{ required: true }]} initialValue={1.5}>
            <InputNumber min={0.01} step={0.1} className="w-full" />
          </Form.Item>
          <Space className="w-full">
            <Form.Item name="length" label={tr('L (cm)', '长 (cm)')}><InputNumber min={0} /></Form.Item>
            <Form.Item name="width" label={tr('W (cm)', '宽 (cm)')}><InputNumber min={0} /></Form.Item>
            <Form.Item name="height" label={tr('H (cm)', '高 (cm)')}><InputNumber min={0} /></Form.Item>
          </Space>
          <Form.Item name="remark" label={tr('Remark', '备注')}><Input /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default CustomerPricingPage;
