import React, { useCallback, useEffect, useState } from 'react';
import { Button, Checkbox, Form, Input, InputNumber, Modal, Select, Space, Table, Tag } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { V4Card, V4ExportButton, V4PageHeader, V4Segmented } from '../../../components/v4';

const FinanceReceiptsPage: React.FC = () => {
  const { tr } = useI18n();
  const [tab, setTab] = useState<'notices' | 'fx'>('notices');
  const [notices, setNotices] = useState<any[]>([]);
  const [exchanges, setExchanges] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [currencies, setCurrencies] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [fxOpen, setFxOpen] = useState(false);
  const [verifyTarget, setVerifyTarget] = useState<any | null>(null);
  const [rejectTarget, setRejectTarget] = useState<any | null>(null);

  const [noticeForm] = Form.useForm();
  const [fxForm] = Form.useForm();
  const [verifyForm] = Form.useForm();
  const [rejectForm] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [n, fx, c, cur]: any[] = await Promise.all([
        request.get('/finance-ops/payment-notices'),
        request.get('/finance-ops/currency-exchanges'),
        request.get('/customers', { params: { pageSize: 200 } }),
        request.get('/master-data/currencies').catch(() => ({ data: [] })),
      ]);
      setNotices(Array.isArray(n?.data) ? n.data : []);
      setExchanges(Array.isArray(fx?.data) ? fx.data : []);
      setCustomers(Array.isArray(c?.data) ? c.data : []);
      setCurrencies(Array.isArray(cur?.data) ? cur.data : []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreateNotice = async () => {
    const v = await noticeForm.validateFields();
    await request.post('/finance-ops/payment-notices', v);
    message.success(tr('Payment notice submitted', '收款通知已登记'));
    setCreateOpen(false);
    noticeForm.resetFields();
    void loadAll();
  };

  const handleVerify = async () => {
    if (!verifyTarget) return;
    const v = await verifyForm.validateFields();
    await request.post(`/finance-ops/payment-notices/${verifyTarget.id}/verify`, v);
    message.success(tr('Payment verified and balance credited', '收款核销成功，已自动入账客户余额'));
    setVerifyTarget(null);
    verifyForm.resetFields();
    void loadAll();
  };

  const handleReject = async () => {
    if (!rejectTarget) return;
    const v = await rejectForm.validateFields();
    await request.post(`/finance-ops/payment-notices/${rejectTarget.id}/reject`, v);
    message.success(tr('Payment notice rejected', '收款通知已驳回'));
    setRejectTarget(null);
    rejectForm.resetFields();
    void loadAll();
  };

  const handleCreateFx = async () => {
    const v = await fxForm.validateFields();
    await request.post('/finance-ops/currency-exchanges', v);
    message.success(tr('Balance exchange recorded', '多币种余额兑换已入账'));
    setFxOpen(false);
    fxForm.resetFields();
    void loadAll();
  };

  const currencyOptions = (currencies.length ? currencies : [{ code: 'CAD' }, { code: 'USD' }, { code: 'CNY' }, { code: 'EUR' }]).map((c: any) => ({
    value: c.code,
    label: c.code,
  }));

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Receipts, Remittances & FX Exchange', '收款核销与多币种余额兑换')}
        subtitle={tr(
          'Verify customer payment remittance slips, convert multi-currency deposits at locked FX rates, and settle monthly bills atomically.',
          '审核客户付款水单，按锁定汇率自动换算入账客户主币种余额并可选一键核销关联月结账单。',
        )}
        extra={
          <Space>
            <V4ExportButton
              entityType="PAYMENT_RECEIPTS"
              supportedFormats={['XLSX', 'CSV']}
              defaultFormat="XLSX"
              modeOptionKey="mode"
              defaultMode="all"
              modeOptions={[
                { value: 'all', label: tr('All (Notices + FX)', '全部（水单 + 换汇双表）') },
                { value: 'notices', label: tr('Payment Notices Only', '仅收款水单') },
                { value: 'exchanges', label: tr('FX Exchanges Only', '仅换汇记录') },
              ]}
              label={tr('Export Receipts', '导出水单/换汇')}
            />
            <Button type="primary" onClick={() => setCreateOpen(true)}>
              {tr('+ Record Remittance', '+ 登记收款通知')}
            </Button>
            <Button onClick={() => setFxOpen(true)}>
              {tr('+ FX Balance Exchange', '+ 余额换汇入账')}
            </Button>
          </Space>
        }
      />

      <V4Card>
        <div className="mb-4">
          <V4Segmented
            value={tab}
            onChange={(v) => setTab(v as 'notices' | 'fx')}
            options={[
              { value: 'notices', label: `${tr('Payment Notices', '收款通知与核销')} (${notices.length})` },
              { value: 'fx', label: `${tr('FX Exchange Ledger', '多币种兑换记录')} (${exchanges.length})` },
            ]}
          />
        </div>

        {tab === 'notices' ? (
          <Table<any>
            rowKey="id"
            scroll={{ x: 'max-content' }}
            loading={loading}
            dataSource={notices}
            columns={[
              { title: tr('Notice No.', '收款单号'), dataIndex: 'noticeNo', width: 165 },
              { title: tr('Customer', '客户'), render: (_, r) => `${r.customer?.code ?? ''} · ${r.customer?.name ?? ''}` },
              {
                title: tr('Remitted', '实付原币'),
                width: 150,
                render: (_, r) => `${Number(r.remitAmount).toFixed(2)} ${r.remitCurrency}`,
              },
              {
                title: tr('Credited (FX)', '折算入账'),
                width: 185,
                render: (_, r) => (
                  <span>
                    <strong>{Number(r.creditedAmount).toFixed(2)} {r.creditedCurrency}</strong>
                    {r.remitCurrency !== r.creditedCurrency && (
                      <Tag className="ml-1" color="cyan">@{Number(r.exchangeRate).toFixed(4)}</Tag>
                    )}
                  </span>
                ),
              },
              { title: tr('Bill Ref', '关联账单'), render: (_, r) => r.bill?.billNo || '—', width: 145 },
              { title: tr('Wire Ref', '水单流水号'), dataIndex: 'referenceNo', render: (v) => v || '—' },
              {
                title: tr('Status', '状态'),
                dataIndex: 'status',
                width: 110,
                render: (v) => (
                  <Tag color={v === 'VERIFIED' ? 'green' : v === 'REJECTED' ? 'red' : 'gold'}>
                    {v}
                  </Tag>
                ),
              },
              {
                title: tr('Actions', '操作'),
                width: 170,
                render: (_, r) =>
                  r.status === 'PENDING' ? (
                    <Space>
                      <Button
                        size="small"
                        type="primary"
                        onClick={() => {
                          setVerifyTarget(r);
                          verifyForm.setFieldsValue({
                            exchangeRate: Number(r.exchangeRate),
                            settleBill: Boolean(r.billId),
                          });
                        }}
                      >
                        {tr('Verify', '审核入账')}
                      </Button>
                      <Button
                        size="small"
                        danger
                        onClick={() => {
                          setRejectTarget(r);
                          rejectForm.resetFields();
                        }}
                      >
                        {tr('Reject', '驳回')}
                      </Button>
                    </Space>
                  ) : (
                    '—'
                  ),
              },
            ]}
          />
        ) : (
          <Table<any>
            rowKey="id"
            scroll={{ x: 'max-content' }}
            loading={loading}
            dataSource={exchanges}
            columns={[
              { title: tr('FX No.', '兑换单号'), dataIndex: 'exchangeNo', width: 160 },
              { title: tr('Customer', '客户'), render: (_, r) => `${r.customer?.code ?? ''} · ${r.customer?.name ?? ''}` },
              { title: tr('From', '源币种金额'), render: (_, r) => `${Number(r.fromAmount).toFixed(2)} ${r.fromCurrency}` },
              { title: tr('Rate', '汇率'), dataIndex: 'exchangeRate', render: (v) => Number(v).toFixed(6) },
              { title: tr('To (Credited)', '入账目标金额'), render: (_, r) => <strong>{Number(r.toAmount).toFixed(2)} {r.toCurrency}</strong> },
              { title: tr('Notice Ref', '来源水单'), render: (_, r) => r.paymentNotice?.noticeNo || tr('Manual FX', '手工换汇') },
              { title: tr('Remark', '备注'), dataIndex: 'remark', render: (v) => v || '—' },
            ]}
          />
        )}
      </V4Card>

      <Modal title={tr('Record Payment Notice', '登记客户收款通知')} open={createOpen} onOk={handleCreateNotice} onCancel={() => setCreateOpen(false)}>
        <Form form={noticeForm} layout="vertical">
          <Form.Item name="customerId" label={tr('Customer', '客户')} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={customers.map((c) => ({ value: c.id, label: `${c.customerCode} · ${c.name}` }))} />
          </Form.Item>
          <Space className="w-full">
            <Form.Item name="remitCurrency" label={tr('Currency', '汇款币种')} initialValue="USD">
              <Select options={currencyOptions} style={{ width: 120 }} />
            </Form.Item>
            <Form.Item name="remitAmount" label={tr('Amount', '汇款金额')} rules={[{ required: true }]}>
              <InputNumber min={0.01} step={10} style={{ width: 180 }} />
            </Form.Item>
            <Form.Item name="exchangeRate" label={tr('FX Rate (optional)', '汇率（留空自动取表）')}>
              <InputNumber min={0.0001} step={0.01} style={{ width: 140 }} />
            </Form.Item>
          </Space>
          <Form.Item name="referenceNo" label={tr('Bank / Wire Ref', '银行流水/水单号')}>
            <Input placeholder="WIRE-20261211-001" />
          </Form.Item>
          <Form.Item name="remark" label={tr('Remark', '备注')}><Input /></Form.Item>
        </Form>
      </Modal>

      <Modal title={tr('Verify & Credit Payment', '确认审核入账')} open={Boolean(verifyTarget)} onOk={handleVerify} onCancel={() => setVerifyTarget(null)}>
        <Form form={verifyForm} layout="vertical">
          <Form.Item name="exchangeRate" label={tr('Locked FX Rate', '锁定结算汇率')} rules={[{ required: true }]}>
            <InputNumber min={0.000001} step={0.01} className="w-full" />
          </Form.Item>
          {verifyTarget?.billId && (
            <Form.Item name="settleBill" valuePropName="checked">
              <Checkbox>{tr('Also mark linked monthly bill as PAID', '同步核销关联月结账单为已结清')}</Checkbox>
            </Form.Item>
          )}
          <Form.Item name="remark" label={tr('Finance Note', '财务审核备注')}><Input /></Form.Item>
        </Form>
      </Modal>

      <Modal title={tr('Reject Payment Notice', '驳回收款通知')} open={Boolean(rejectTarget)} onOk={handleReject} onCancel={() => setRejectTarget(null)}>
        <Form form={rejectForm} layout="vertical">
          <Form.Item name="reason" label={tr('Rejection Reason', '驳回原因')} rules={[{ required: true }]}>
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal title={tr('Manual Multi-Currency Balance Exchange', '手工多币种余额兑换入账')} open={fxOpen} onOk={handleCreateFx} onCancel={() => setFxOpen(false)}>
        <Form form={fxForm} layout="vertical">
          <Form.Item name="customerId" label={tr('Customer', '客户')} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={customers.map((c) => ({ value: c.id, label: `${c.customerCode} · ${c.name}` }))} />
          </Form.Item>
          <Space className="w-full">
            <Form.Item name="fromCurrency" label={tr('From', '源币种')} initialValue="USD" rules={[{ required: true }]}>
              <Select options={currencyOptions} style={{ width: 110 }} />
            </Form.Item>
            <Form.Item name="fromAmount" label={tr('From Amount', '源金额')} rules={[{ required: true }]}>
              <InputNumber min={0.01} style={{ width: 150 }} />
            </Form.Item>
            <Form.Item name="toCurrency" label={tr('To', '目标币种')} initialValue="CAD" rules={[{ required: true }]}>
              <Select options={currencyOptions} style={{ width: 110 }} />
            </Form.Item>
          </Space>
          <Form.Item name="exchangeRate" label={tr('FX Rate (optional)', '汇率（留空自动读取汇率表）')}>
            <InputNumber min={0.000001} step={0.01} className="w-full" />
          </Form.Item>
          <Form.Item name="remark" label={tr('Remark', '备注')}><Input /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default FinanceReceiptsPage;
