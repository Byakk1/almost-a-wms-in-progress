import React, { useCallback, useEffect, useState } from 'react';
import { Button, Checkbox, Form, Input, InputNumber, Modal, Select, Space, Table, Tag } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { V4Card, V4PageHeader, V4Segmented } from '../../../components/v4';
import PnlLmsPanel from './PnlLmsPanel';
import GlobalFinancePanel, { type GlobalFinanceMode } from './GlobalFinancePanel';

const LedgerCreditPage: React.FC = () => {
  const { tr } = useI18n();
  const [tab, setTab] = useState<'manual' | 'credit' | 'storage' | 'ledger' | 'pnl' | 'lms' | GlobalFinanceMode>('manual');
  const [manualCharges, setManualCharges] = useState<any[]>([]);
  const [creditApps, setCreditApps] = useState<any[]>([]);
  const [storageFees, setStorageFees] = useState<any[]>([]);
  const [feeLedger, setFeeLedger] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [warehouses, setWarehouses] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const [mcOpen, setMcOpen] = useState(false);
  const [crOpen, setCrOpen] = useState(false);
  const [rejectApp, setRejectApp] = useState<any | null>(null);
  const [mcForm] = Form.useForm();
  const [crForm] = Form.useForm();
  const [rejectForm] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [mc, cr, st, fl, cust, wh]: any[] = await Promise.all([
        request.get('/finance-ops/manual-charges'),
        request.get('/finance-ops/credit-applications'),
        request.get('/finance-ops/storage-fees'),
        request.get('/finance-ops/fee-ledger'),
        request.get('/customers', { params: { pageSize: 200 } }),
        request.get('/warehouses').catch(() => ({ data: [] })),
      ]);
      setManualCharges(Array.isArray(mc?.data) ? mc.data : []);
      setCreditApps(Array.isArray(cr?.data) ? cr.data : []);
      setStorageFees(Array.isArray(st?.data) ? st.data : []);
      setFeeLedger(Array.isArray(fl?.data) ? fl.data : []);
      setCustomers(Array.isArray(cust?.data) ? cust.data : []);
      setWarehouses(Array.isArray(wh?.data) ? wh.data : []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreateManualCharge = async () => {
    const v = await mcForm.validateFields();
    await request.post('/finance-ops/manual-charges', v);
    message.success(tr('Manual receivable created (auto-included in next monthly bill)', '手工应收已创建（下期月结自动汇总）'));
    setMcOpen(false);
    mcForm.resetFields();
    void loadAll();
  };

  const handleVoidManual = async (id: string) => {
    await request.post(`/finance-ops/manual-charges/${id}/void`);
    message.success(tr('Manual charge voided', '已作废该手工应收'));
    void loadAll();
  };

  const handleCreateCreditApp = async () => {
    const v = await crForm.validateFields();
    await request.post('/finance-ops/credit-applications', v);
    message.success(tr('Credit limit application submitted', '信用额度申请已提交'));
    setCrOpen(false);
    crForm.resetFields();
    void loadAll();
  };

  const handleApproveCredit = async (id: string) => {
    await request.post(`/finance-ops/credit-applications/${id}/approve`, { reviewNote: 'Approved by Finance' });
    message.success(tr('Credit limit approved and updated', '已批准调额并更新客户信用额度'));
    void loadAll();
  };

  const handleRejectCredit = async () => {
    if (!rejectApp) return;
    const v = await rejectForm.validateFields();
    await request.post(`/finance-ops/credit-applications/${rejectApp.id}/reject`, v);
    message.success(tr('Credit application rejected', '已驳回额度申请'));
    setRejectApp(null);
    rejectForm.resetFields();
    void loadAll();
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Manual Receivables, Storage & Credit', '手工应收、仓租明细与信用额度审批')}
        subtitle={tr(
          'Post manual adjustments/credit memos into live monthly billing, review storage CBM-days, audit all charge events, and approve customer credit limits.',
          '登记手工应收与赔付冲减（实时进入月结账单）、查询客户仓租库龄快照、全链路费用流水及信用额度审批。',
        )}
        extra={
          <Space>
            <Button type="primary" onClick={() => setMcOpen(true)}>
              {tr('+ Manual Charge', '+ 新增手工应收')}
            </Button>
            <Button onClick={() => setCrOpen(true)}>
              {tr('+ Credit Application', '+ 发起额度申请')}
            </Button>
          </Space>
        }
      />

      <V4Card>
        <div className="mb-4 overflow-x-auto">
          <V4Segmented
            value={tab}
            onChange={(v) => setTab(v as any)}
            options={[
              { value: 'manual', label: `${tr('Manual Charges', '手工应收')} (${manualCharges.length})` },
              { value: 'credit', label: `${tr('Credit Approvals', '额度审核')} (${creditApps.length})` },
              { value: 'storage', label: `${tr('Storage Usage', '客户仓租查询')} (${storageFees.length})` },
              { value: 'ledger', label: `${tr('All Fee Ledger', '全链路费用查询')} (${feeLedger.length})` },
              { value: 'pnl', label: tr('Customer P&L', '客户真实毛利 P&L') },
              { value: 'lms', label: tr('LMS Lite (UPH/LPH)', '员工工时绩效') },
              { value: 'arAging', label: tr('AR Aging & Dunning', '应收账龄与催收') },
              { value: 'creditNotes', label: tr('Credit Notes', '贷项通知单') },
              { value: 'disputes', label: tr('Disputes', '账单争议') },
              { value: 'entitiesFx', label: tr('Entities & FX', '多法人与汇率') },
            ]}
          />
        </div>

        {tab === 'manual' && (
          <Table<any>
            rowKey="id"
            scroll={{ x: 'max-content' }}
            loading={loading}
            dataSource={manualCharges}
            columns={[
              { title: tr('Charge No.', '单号'), dataIndex: 'chargeNo', width: 160 },
              { title: tr('Customer', '客户'), render: (_, r) => `${r.customer?.code ?? ''} · ${r.customer?.name ?? ''}` },
              { title: tr('Type', '类型'), dataIndex: 'chargeType', width: 120, render: (v) => <Tag>{v}</Tag> },
              { title: tr('Description', '费用说明'), dataIndex: 'description' },
              {
                title: tr('Amount', '金额'),
                dataIndex: 'amount',
                width: 130,
                render: (v, r) => (
                  <strong className={Number(v) < 0 ? 'text-emerald-600' : 'text-amber-600'}>
                    {Number(v).toFixed(2)} {r.currency}
                  </strong>
                ),
              },
              {
                title: tr('Status', '状态'),
                dataIndex: 'status',
                width: 110,
                render: (v) => <Tag color={v === 'BILLED' ? 'green' : v === 'VOID' ? 'default' : 'blue'}>{v}</Tag>,
              },
              {
                title: tr('Actions', '操作'),
                width: 100,
                render: (_, r) =>
                  r.status === 'PENDING' ? (
                    <Button size="small" danger type="link" onClick={() => void handleVoidManual(r.id)}>
                      {tr('Void', '作废')}
                    </Button>
                  ) : (
                    '—'
                  ),
              },
            ]}
          />
        )}

        {tab === 'credit' && (
          <Table<any>
            rowKey="id"
            scroll={{ x: 'max-content' }}
            loading={loading}
            dataSource={creditApps}
            columns={[
              { title: tr('App No.', '申请单号'), dataIndex: 'applicationNo', width: 155 },
              { title: tr('Customer', '客户'), render: (_, r) => `${r.customer?.code ?? ''} · ${r.customer?.name ?? ''}` },
              { title: tr('Current Limit', '原额度'), dataIndex: 'currentLimit', width: 120, render: (v) => Number(v).toFixed(2) },
              { title: tr('Requested Limit', '申请额度'), dataIndex: 'requestedLimit', width: 130, render: (v) => <strong>{Number(v).toFixed(2)}</strong> },
              { title: tr('Reason', '申请理由'), dataIndex: 'reason' },
              {
                title: tr('Status', '状态'),
                dataIndex: 'status',
                width: 110,
                render: (v) => <Tag color={v === 'APPROVED' ? 'green' : v === 'REJECTED' ? 'red' : 'gold'}>{v}</Tag>,
              },
              {
                title: tr('Actions', '审批操作'),
                width: 165,
                render: (_, r) =>
                  r.status === 'PENDING' ? (
                    <Space>
                      <Button size="small" type="primary" onClick={() => void handleApproveCredit(r.id)}>
                        {tr('Approve', '批准')}
                      </Button>
                      <Button
                        size="small"
                        danger
                        onClick={() => {
                          setRejectApp(r);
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
        )}

        {tab === 'storage' && (
          <Table<any>
            rowKey={(r) => `${r.customerId}-${r.period}`}
            loading={loading}
            dataSource={storageFees}
            columns={[
              { title: tr('Period', '账期'), dataIndex: 'period', width: 110 },
              { title: tr('Customer', '客户'), render: (_, r) => `${r.customerCode} · ${r.customerName}` },
              { title: tr('Snapshot Days', '快照天数'), dataIndex: 'snapshotDays', width: 120 },
              { title: tr('Qty-Days', '累计件·天'), dataIndex: 'totalQtyDays', width: 130 },
              { title: tr('CBM-Days', '累计方·天 (CBM)'), dataIndex: 'totalCbmDays', width: 150 },
              { title: tr('Max Stock Age (d)', '最大库龄 (天)'), dataIndex: 'maxAgeDays', width: 140 },
            ]}
          />
        )}

        {tab === 'ledger' && (
          <Table<any>
            rowKey="id"
            loading={loading}
            dataSource={feeLedger}
            columns={[
              { title: tr('Source', '费用来源'), dataIndex: 'source', width: 145, render: (v) => <Tag color="blue">{v}</Tag> },
              { title: tr('Ref No.', '业务单号'), dataIndex: 'refNo', width: 165 },
              { title: tr('Customer', '客户'), render: (_, r) => `${r.customerCode} · ${r.customerName}` },
              { title: tr('Fee Item', '费用明细'), dataIndex: 'feeName' },
              { title: tr('Amount', '金额'), width: 130, render: (_, r) => <strong>{Number(r.amount).toFixed(2)} {r.currency}</strong> },
              { title: tr('Status', '状态'), dataIndex: 'status', width: 115, render: (v) => <Tag>{v}</Tag> },
            ]}
          />
        )}

        {(tab === 'pnl' || tab === 'lms') && (
          <PnlLmsPanel mode={tab} warehouses={warehouses} />
        )}

        {(tab === 'arAging' || tab === 'creditNotes' || tab === 'disputes' || tab === 'entitiesFx') && (
          <GlobalFinancePanel mode={tab} />
        )}
      </V4Card>

      <Modal title={tr('Create Manual Receivable / Credit Memo', '新增手工应收 / 冲减单')} open={mcOpen} onOk={handleCreateManualCharge} onCancel={() => setMcOpen(false)}>
        <Form form={mcForm} layout="vertical">
          <Form.Item name="customerId" label={tr('Customer', '客户')} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={customers.map((c) => ({ value: c.id, label: `${c.customerCode} · ${c.name}` }))} />
          </Form.Item>
          <Form.Item name="warehouseId" label={tr('Warehouse (determines tax province)', '仓库（决定税区）')}>
            <Select allowClear options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))} />
          </Form.Item>
          <Form.Item name="chargeType" label={tr('Charge Type', '费用类型')} initialValue="VAS">
            <Select
              options={[
                { value: 'HANDLING', label: 'HANDLING' },
                { value: 'STORAGE_ADJ', label: 'STORAGE_ADJ' },
                { value: 'VAS', label: 'VAS' },
                { value: 'CLAIM_CREDIT', label: 'CLAIM_CREDIT' },
                { value: 'OTHER', label: 'OTHER' },
              ]}
            />
          </Form.Item>
          <Form.Item name="description" label={tr('Description', '费用说明')} rules={[{ required: true }]}>
            <Input placeholder="Special pallet rework / Claim credit" />
          </Form.Item>
          <Form.Item name="amount" label={tr('Amount (negative = credit memo)', '金额（负数表示冲减/赔付）')} rules={[{ required: true }]}>
            <InputNumber step={5} className="w-full" />
          </Form.Item>
          <Form.Item name="taxable" valuePropName="checked" initialValue={true}>
            <Checkbox>{tr('Taxable at warehouse province', '按仓库所属税区计税')}</Checkbox>
          </Form.Item>
        </Form>
      </Modal>

      <Modal title={tr('Submit Credit Limit Application', '发起信用额度申请')} open={crOpen} onOk={handleCreateCreditApp} onCancel={() => setCrOpen(false)}>
        <Form form={crForm} layout="vertical">
          <Form.Item name="customerId" label={tr('Customer', '客户')} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={customers.map((c) => ({ value: c.id, label: `${c.customerCode} · ${c.name}` }))} />
          </Form.Item>
          <Form.Item name="requestedLimit" label={tr('Requested Credit Limit', '申请新额度')} rules={[{ required: true }]}>
            <InputNumber min={0} step={500} className="w-full" />
          </Form.Item>
          <Form.Item name="reason" label={tr('Business Justification', '申请说明')} rules={[{ required: true }]}>
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal title={tr('Reject Credit Application', '驳回信用额度申请')} open={Boolean(rejectApp)} onOk={handleRejectCredit} onCancel={() => setRejectApp(null)}>
        <Form form={rejectForm} layout="vertical">
          <Form.Item name="reason" label={tr('Rejection Reason', '驳回原因')} rules={[{ required: true }]}>
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default LedgerCreditPage;
