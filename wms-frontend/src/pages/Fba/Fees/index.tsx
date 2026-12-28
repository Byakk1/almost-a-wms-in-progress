import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, Modal, Select, Space, Table, Tabs, Tag } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { formatCustomerLabel } from '../../../utils/customerLabel';
import { V4Card, V4PageHeader } from '../../../components/v4';

const FbaFeesPage: React.FC = () => {
  const { tr } = useI18n();
  const [rules, setRules] = useState<any[]>([]);
  const [charges, setCharges] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const [ruleOpen, setRuleOpen] = useState(false);
  const [chargeOpen, setChargeOpen] = useState(false);
  const [ruleForm] = Form.useForm();
  const [chargeForm] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [rRes, cRes, cuRes]: any[] = await Promise.all([
        request.get('/fba/fee-rules', { params: { includeInactive: 'true' } }),
        request.get('/fba/charges'),
        request.get('/customers', { params: { pageSize: 200 } }),
      ]);
      setRules(Array.isArray(rRes?.data) ? rRes.data : []);
      setCharges(Array.isArray(cRes?.data) ? cRes.data : []);
      setCustomers(Array.isArray(cuRes?.data) ? cuRes.data : []);
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const saveRule = async () => {
    const v = await ruleForm.validateFields();
    await request.post('/fba/fee-rules', v);
    message.success(tr('FBA fee rule saved', 'FBA 费用规则已保存'));
    setRuleOpen(false);
    ruleForm.resetFields();
    loadAll();
  };

  const saveCharge = async () => {
    const v = await chargeForm.validateFields();
    await request.post('/fba/charges', v);
    message.success(tr('Manual FBA charge recorded & queued for billing', 'FBA 手工收费已记账并自动纳入月结账单'));
    setChargeOpen(false);
    chargeForm.resetFields();
    loadAll();
  };

  return (
    <div className="space-y-4">
      <V4PageHeader
        title={tr('FBA Fee Rules & Manual Charges', 'FBA 费用设置与手工收费')}
        subtitle={tr(
          'Configure FNSKU/carton labeling, remeasure & palletizing rates, and audit manual FBA charges auto-billed into monthly invoices.',
          '配置换标/贴箱唛/重测/打托标准价目，以及自动汇入月结账单（FBA_VAS_FEE）的手工收费明细。',
        )}
        extra={
          <Space>
            <Button onClick={() => setChargeOpen(true)}>{tr('Log Manual Charge', '登记手工收费')}</Button>
            <Button type="primary" onClick={() => setRuleOpen(true)}>{tr('Upsert Fee Rule', '维护费用规则')}</Button>
          </Space>
        }
      />

      <V4Card>
        <Tabs
          items={[
            {
              key: 'rules',
              label: tr(`Fee Rules (${rules.length})`, `FBA 费用设置 (${rules.length})`),
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  loading={loading}
                  dataSource={rules}
                  columns={[
                    { title: tr('Code', '规则码'), dataIndex: 'code', render: (v) => <span className="font-mono font-bold">{v}</span> },
                    { title: tr('Name', '费用名称'), dataIndex: 'name' },
                    { title: tr('Category', '分类'), dataIndex: 'feeCategory', render: (v) => <Tag color="purple">{v}</Tag> },
                    { title: tr('Unit', '计费单位'), dataIndex: 'unitType', render: (v) => <Tag>{v}</Tag> },
                    { title: tr('Unit Price', '单价'), render: (_, r) => <span className="font-mono font-semibold">{r.unitPrice} {r.currency}</span> },
                  ]}
                />
              ),
            },
            {
              key: 'charges',
              label: tr(`Charge Ledger (${charges.length})`, `FBA 手工收费流水 (${charges.length})`),
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  loading={loading}
                  dataSource={charges}
                  columns={[
                    { title: tr('Time', '记账时间'), dataIndex: 'chargedAt', render: (v: string) => v?.slice(0, 19).replace('T', ' ') },
                    { title: tr('Customer', '客户'), render: (_, r) => r.customer ? `${r.customer.code} · ${r.customer.name}` : '—' },
                    { title: tr('Ref No', '关联单号'), dataIndex: 'refNo', render: (v) => <span className="font-mono">{v}</span> },
                    { title: tr('Fee Item', '费项'), dataIndex: 'feeName' },
                    { title: tr('Qty', '数量'), dataIndex: 'qty' },
                    { title: tr('Total', '金额'), render: (_, r) => <span className="font-mono font-bold">{r.totalAmount} {r.currency}</span> },
                    { title: tr('Billed', '纳入账单'), dataIndex: 'billable', render: (v: boolean) => <Tag color={v ? 'green' : 'default'}>{v ? 'BILLABLE' : 'INTERNAL'}</Tag> },
                  ]}
                />
              ),
            },
          ]}
        />
      </V4Card>

      <Modal open={ruleOpen} title={tr('Upsert FBA Fee Rule', '维护 FBA 费用规则')} onCancel={() => setRuleOpen(false)} onOk={saveRule}>
        <Form form={ruleForm} layout="vertical" initialValues={{ feeCategory: 'LABEL_FNSKU', unitType: 'PER_UNIT', currency: 'CAD', unitPrice: 0.5 }}>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="code" label={tr('Code', '规则编码')} rules={[{ required: true }]}><Input placeholder="FBA-REPACK-01" /></Form.Item>
            <Form.Item name="feeCategory" label={tr('Category', '类别')}>
              <Select options={['LABEL_FNSKU', 'LABEL_CARTON', 'REPACK', 'REMEASURE', 'PALLETIZE', 'UNLOAD', 'OTHER'].map((v) => ({ value: v, label: v }))} />
            </Form.Item>
          </div>
          <Form.Item name="name" label={tr('Name', '费用名称')} rules={[{ required: true }]}><Input /></Form.Item>
          <div className="grid grid-cols-3 gap-2">
            <Form.Item name="unitType" label={tr('Unit', '单位')}>
              <Select options={['PER_UNIT', 'PER_BOX', 'PER_PALLET', 'PER_ORDER'].map((v) => ({ value: v, label: v }))} />
            </Form.Item>
            <Form.Item name="unitPrice" label={tr('Price', '单价')} rules={[{ required: true }]}><InputNumber min={0} step={0.1} precision={2} className="w-full" /></Form.Item>
            <Form.Item name="currency" label={tr('Currency', '币种')}><Input maxLength={3} /></Form.Item>
          </div>
        </Form>
      </Modal>

      <Modal open={chargeOpen} title={tr('Log Manual FBA Charge', '手工记账 FBA 费用')} onCancel={() => setChargeOpen(false)} onOk={saveCharge}>
        <Form form={chargeForm} layout="vertical" initialValues={{ qty: 1, billable: true }}>
          <Form.Item name="customerId" label={tr('Customer', '客户')} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={customers.map((c) => ({ value: c.id, label: formatCustomerLabel(c) }))} />
          </Form.Item>
          <Form.Item name="feeRuleCode" label={tr('Fee Rule', '费用规则（可选）')}>
            <Select allowClear options={rules.map((r) => ({ value: r.code, label: `${r.code} · ${r.name} (${r.unitPrice} ${r.currency})` }))} />
          </Form.Item>
          <div className="grid grid-cols-3 gap-2">
            <Form.Item name="feeName" label={tr('Custom Name', '自定义费项')}><Input /></Form.Item>
            <Form.Item name="qty" label={tr('Qty', '数量')} rules={[{ required: true }]}><InputNumber min={1} className="w-full" /></Form.Item>
            <Form.Item name="unitPrice" label={tr('Unit Price', '单价')}><InputNumber min={0} step={0.1} precision={2} className="w-full" /></Form.Item>
          </div>
          <Form.Item name="refNo" label={tr('Ref No', '关联单号')}><Input placeholder="FBAO-... / FBAT-..." /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default FbaFeesPage;
