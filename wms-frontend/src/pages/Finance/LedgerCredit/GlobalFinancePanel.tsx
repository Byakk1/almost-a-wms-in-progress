import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Table, Tag } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { V4KpiCard, V4StatusPill, IconAlert, IconOutbound, IconTransit } from '../../../components/v4';

export type GlobalFinanceMode = 'arAging' | 'creditNotes' | 'disputes' | 'entitiesFx';

const GlobalFinancePanel: React.FC<{ mode: GlobalFinanceMode }> = ({ mode }) => {
  const { tr } = useI18n();
  const [loading, setLoading] = useState(false);
  const [aging, setAging] = useState<any>(null);
  const [creditNotes, setCreditNotes] = useState<any[]>([]);
  const [disputes, setDisputes] = useState<any[]>([]);
  const [entities, setEntities] = useState<any[]>([]);
  const [fxHistory, setFxHistory] = useState<any[]>([]);
  const [bills, setBills] = useState<any[]>([]);

  const [cnModalOpen, setCnModalOpen] = useState(false);
  const [entityModalOpen, setEntityModalOpen] = useState(false);
  const [resolveTarget, setResolveTarget] = useState<any | null>(null);
  const [cnForm] = Form.useForm();
  const [entityForm] = Form.useForm();
  const [resolveForm] = Form.useForm();

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      if (mode === 'arAging') {
        const res: any = await request.get('/finance-ops/ar-aging');
        setAging(res?.data ?? null);
      } else if (mode === 'creditNotes') {
        const [cnRes, billsRes]: any[] = await Promise.all([
          request.get('/finance-ops/credit-notes'),
          request.get('/bills', { params: { pageSize: 100 } }).catch(() => ({ data: [] })),
        ]);
        setCreditNotes(Array.isArray(cnRes?.data) ? cnRes.data : []);
        setBills(Array.isArray(billsRes?.data) ? billsRes.data : []);
      } else if (mode === 'disputes') {
        const res: any = await request.get('/finance-ops/disputes');
        setDisputes(Array.isArray(res?.data) ? res.data : []);
      } else {
        const [entRes, fxRes]: any[] = await Promise.all([
          request.get('/finance-ops/billing-entities'),
          request.get('/finance-ops/fx-history', { params: { limit: 60 } }),
        ]);
        setEntities(Array.isArray(entRes?.data) ? entRes.data : []);
        setFxHistory(Array.isArray(fxRes?.data) ? fxRes.data : []);
      }
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, [mode]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleRunDunning = async (dryRun = false) => {
    const res: any = await request.post('/finance-ops/ar-dunning/run', { dryRun });
    const d = res?.data;
    message.success(
      tr(
        `${dryRun ? '[Preview] ' : ''}AR Dunning: ${d?.remindedCount ?? 0} customer(s) flagged, ${d?.holdActivatedCount ?? 0} prepaid hold(s) enabled`,
        `${dryRun ? '[预览] ' : ''}逾期催收完成：标记 ${d?.remindedCount ?? 0} 家客户，自动触发欠费冻结 ${d?.holdActivatedCount ?? 0} 家`,
      ),
    );
    if (!dryRun) void loadData();
  };

  const handleExportGlJournal = async () => {
    const res: any = await request.get('/finance-ops/accounting/gl-journal');
    const csv = res?.data?.csv;
    if (!csv) {
      message.info(tr('No GL journal entries available', '暂无可导出的总账凭证'));
      return;
    }
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cherry-wms-gl-journal-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    message.success(
      tr(
        `Exported ${res?.data?.entryCount ?? 0} balanced GL journal lines`,
        `已导出 ${res?.data?.entryCount ?? 0} 条借贷平衡总账凭证 CSV`,
      ),
    );
  };

  const handleCreateCn = async () => {
    const v = await cnForm.validateFields();
    await request.post('/finance-ops/credit-notes', v);
    message.success(tr('Credit note draft created', '贷项通知单草稿已创建'));
    setCnModalOpen(false);
    cnForm.resetFields();
    void loadData();
  };

  const handleCnAction = async (id: string, action: 'approve' | 'apply' | 'void') => {
    await request.post(`/finance-ops/credit-notes/${id}/${action}`, {});
    message.success(tr(`Credit note ${action}d`, `贷项通知单已执行 ${action}`));
    void loadData();
  };

  const handleReviewDispute = async (id: string) => {
    await request.post(`/finance-ops/disputes/${id}/review`, {});
    message.success(tr('Dispute moved to UNDER_REVIEW', '争议已进入财务核查中'));
    void loadData();
  };

  const handleResolveDispute = async () => {
    if (!resolveTarget) return;
    const v = await resolveForm.validateFields();
    await request.post(`/finance-ops/disputes/${resolveTarget.id}/resolve`, v);
    message.success(tr('Dispute resolved', '账单争议已办结'));
    setResolveTarget(null);
    resolveForm.resetFields();
    void loadData();
  };

  const handleCreateEntity = async () => {
    const v = await entityForm.validateFields();
    await request.post('/finance-ops/billing-entities', v);
    message.success(tr('Billing entity created', '结算法人实体已创建'));
    setEntityModalOpen(false);
    entityForm.resetFields();
    void loadData();
  };

  const handleSyncFx = async () => {
    const res: any = await request.post('/finance-ops/fx-sync', { source: 'ECB' });
    message.success(
      tr(
        `FX feed synced (${res?.data?.mode ?? 'SANDBOX'}): ${res?.data?.upserted ?? 0} currencies updated`,
        `汇率快照已同步（${res?.data?.mode ?? 'SANDBOX'}）：更新 ${res?.data?.upserted ?? 0} 个币种`,
      ),
    );
    void loadData();
  };

  if (mode === 'arAging') {
    const s = aging?.summary;
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[12.5px] text-v4-muted">
            {tr('Accounts Receivable Aging buckets & automated overdue dunning', '应收账龄分桶分析（未到期 / 1-30 / 31-60 / 61-90 / 90+ 天）与逾期自动催收')}
          </div>
          <Space>
            <Button onClick={() => void handleExportGlJournal()}>
              {tr('Export GL Journal CSV', '导出总账凭证 CSV')}
            </Button>
            <Button onClick={() => void handleRunDunning(true)}>
              {tr('Preview Dunning', '预演逾期催收')}
            </Button>
            <Popconfirm
              title={tr('Run AR Dunning and auto-hold severely overdue accounts?', '确认执行逾期催收并对重度逾期客户自动启用欠费冻结？')}
              onConfirm={() => void handleRunDunning(false)}
            >
              <Button type="primary">{tr('Run AR Dunning', '执行逾期催收')}</Button>
            </Popconfirm>
          </Space>
        </div>

        {s && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <V4KpiCard icon={<IconTransit size={20} />} tone="green" label={tr('Current (Not Due)', '未到期应收')} value={s.current.toFixed(2)} />
            <V4KpiCard icon={<IconOutbound size={20} />} tone="amber" label={tr('1–60 Days Overdue', '逾期 1–60 天')} value={(s.days1To30 + s.days31To60).toFixed(2)} />
            <V4KpiCard icon={<IconAlert size={20} />} tone={(s.days61To90 + s.days90Plus) > 0 ? 'red' : 'neutral'} label={tr('61+ Days Overdue', '逾期 61 天以上')} value={(s.days61To90 + s.days90Plus).toFixed(2)} />
            <V4KpiCard icon={<IconTransit size={20} />} tone="primary" label={tr('Total Open AR', '应收未结总额')} value={s.totalOutstanding.toFixed(2)} />
          </div>
        )}

        <Table<any>
          rowKey="customerId"
          loading={loading}
          scroll={{ x: 'max-content' }}
          dataSource={aging?.customers ?? []}
          columns={[
            { title: tr('Customer', '客户'), render: (_, r) => `${r.customerCode} · ${r.customerName}` },
            { title: tr('Term', '账期'), width: 90, render: (_, r) => `Net-${r.paymentTermDays}` },
            { title: tr('Current', '未到期'), dataIndex: 'current', width: 110, align: 'right', render: (v) => Number(v).toFixed(2) },
            { title: '1–30d', dataIndex: 'days1To30', width: 100, align: 'right', render: (v) => Number(v).toFixed(2) },
            { title: '31–60d', dataIndex: 'days31To60', width: 100, align: 'right', render: (v) => Number(v).toFixed(2) },
            { title: '61–90d', dataIndex: 'days61To90', width: 100, align: 'right', render: (v) => Number(v).toFixed(2) },
            { title: '90+d', dataIndex: 'days90Plus', width: 100, align: 'right', render: (v) => <span className={Number(v) > 0 ? 'text-v4-red font-bold' : ''}>{Number(v).toFixed(2)}</span> },
            { title: tr('Total Open', '合计未结'), width: 130, align: 'right', render: (_, r) => <strong>{Number(r.totalOutstanding).toFixed(2)} {r.currency}</strong> },
            { title: tr('Max Overdue', '最长逾期'), width: 110, render: (_, r) => (r.maxDaysPastDue > 0 ? <Tag color="red">{r.maxDaysPastDue}d</Tag> : <Tag color="green">0d</Tag>) },
          ]}
        />
      </div>
    );
  }

  if (mode === 'creditNotes') {
    return (
      <div className="space-y-3">
        <div className="flex justify-between items-center">
          <span className="text-[12.5px] text-v4-muted">
            {tr('Immutable formal credit notes linked to CustomerBills (preserves finalized invoice amount)', '正式贷项通知单（关联月结账单，审批冲抵后原子入账并严守 Σ 流水 = 余额）')}
          </span>
          <Button type="primary" onClick={() => setCnModalOpen(true)}>
            {tr('+ New Credit Note', '+ 新增贷项通知单')}
          </Button>
        </div>

        <Table<any>
          rowKey="id"
          loading={loading}
          scroll={{ x: 'max-content' }}
          dataSource={creditNotes}
          columns={[
            { title: tr('Credit Note No', '贷项单号'), dataIndex: 'creditNoteNo', width: 165, render: (v) => <span className="v4-mono font-semibold">{v}</span> },
            { title: tr('Bill', '关联账单'), width: 160, render: (_, r) => r.bill?.billNo ?? r.billId },
            { title: tr('Customer', '客户'), render: (_, r) => `${r.customer?.code ?? ''} · ${r.customer?.name ?? ''}` },
            { title: tr('Amount', '金额'), width: 130, render: (_, r) => <strong>+{Number(r.amount).toFixed(2)} {r.currency}</strong> },
            { title: tr('Reason', '冲抵原因'), dataIndex: 'reason' },
            {
              title: tr('Status', '状态'),
              width: 120,
              render: (_, r) => (
                <V4StatusPill
                  label={r.status}
                  tone={r.status === 'APPLIED' ? 'green' : r.status === 'APPROVED' ? 'primary' : r.status === 'VOID' ? 'neutral' : 'amber'}
                />
              ),
            },
            {
              title: tr('Actions', '操作'),
              width: 220,
              render: (_, r) => (
                <Space size={6}>
                  {r.status === 'DRAFT' && (
                    <Button size="small" type="primary" onClick={() => void handleCnAction(r.id, 'approve')}>
                      {tr('Approve', '审批通过')}
                    </Button>
                  )}
                  {r.status === 'APPROVED' && (
                    <Popconfirm title={tr('Apply credit note to customer balance now?', '确认冲抵入账并增加客户余额？')} onConfirm={() => void handleCnAction(r.id, 'apply')}>
                      <Button size="small" type="primary">{tr('Apply to Ledger', '冲抵入账')}</Button>
                    </Popconfirm>
                  )}
                  {(r.status === 'DRAFT' || r.status === 'APPROVED') && (
                    <Button size="small" danger onClick={() => void handleCnAction(r.id, 'void')}>
                      {tr('Void', '作废')}
                    </Button>
                  )}
                </Space>
              ),
            },
          ]}
        />

        <Modal title={tr('Create Formal Credit Note', '创建正式贷项通知单')} open={cnModalOpen} onOk={() => void handleCreateCn()} onCancel={() => setCnModalOpen(false)} destroyOnHidden>
          <Form form={cnForm} layout="vertical">
            <Form.Item name="billId" label={tr('Target Bill', '关联月结账单')} rules={[{ required: true }]}>
              <Select
                showSearch
                optionFilterProp="label"
                options={bills.map((b) => ({
                  value: b.id,
                  label: `${b.billNo} (${b.period} · ${Number(b.amount).toFixed(2)} ${b.currency})`,
                }))}
              />
            </Form.Item>
            <Form.Item name="amount" label={tr('Credit Amount', '贷项冲抵金额')} rules={[{ required: true }]}>
              <InputNumber min={0.01} precision={2} className="w-full" />
            </Form.Item>
            <Form.Item name="reason" label={tr('Reason (Audited)', '原因说明（写入审计）')} rules={[{ required: true }]}>
              <Input.TextArea rows={3} />
            </Form.Item>
          </Form>
        </Modal>
      </div>
    );
  }

  if (mode === 'disputes') {
    return (
      <div className="space-y-3">
        <Table<any>
          rowKey="id"
          loading={loading}
          scroll={{ x: 'max-content' }}
          dataSource={disputes}
          columns={[
            { title: tr('Dispute No', '争议单号'), dataIndex: 'disputeNo', width: 165, render: (v) => <span className="v4-mono font-semibold">{v}</span> },
            { title: tr('Bill', '关联账单'), width: 160, render: (_, r) => r.bill?.billNo ?? r.billId },
            { title: tr('Customer', '客户'), render: (_, r) => `${r.customer?.code ?? ''} · ${r.customer?.name ?? ''}` },
            { title: tr('Disputed Amt', '争议金额'), width: 130, render: (_, r) => <strong>{Number(r.disputedAmount).toFixed(2)} {r.currency}</strong> },
            { title: tr('Reason', '争议理由'), dataIndex: 'reason' },
            {
              title: tr('Status', '状态'),
              width: 145,
              render: (_, r) => (
                <V4StatusPill
                  label={r.status}
                  tone={r.status === 'RESOLVED_CREDITED' ? 'green' : r.status === 'RESOLVED_REJECTED' ? 'red' : 'amber'}
                />
              ),
            },
            {
              title: tr('Actions', '操作'),
              width: 200,
              render: (_, r) => (
                <Space size={6}>
                  {r.status === 'OPEN' && (
                    <Button size="small" onClick={() => void handleReviewDispute(r.id)}>
                      {tr('Start Review', '受理核查')}
                    </Button>
                  )}
                  {(r.status === 'OPEN' || r.status === 'UNDER_REVIEW') && (
                    <Button
                      size="small"
                      type="primary"
                      onClick={() => {
                        setResolveTarget(r);
                        resolveForm.setFieldsValue({
                          outcome: 'RESOLVED_CREDITED',
                          approvedCreditAmount: Number(r.disputedAmount),
                          autoApproveCreditNote: true,
                        });
                      }}
                    >
                      {tr('Resolve', '裁定办结')}
                    </Button>
                  )}
                </Space>
              ),
            },
          ]}
        />

        <Modal title={tr('Resolve Invoice Dispute', '裁定账单争议')} open={Boolean(resolveTarget)} onOk={() => void handleResolveDispute()} onCancel={() => setResolveTarget(null)} destroyOnHidden>
          <Form form={resolveForm} layout="vertical">
            <Form.Item name="outcome" label={tr('Resolution Outcome', '裁定结果')} rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'RESOLVED_CREDITED', label: tr('Approve Credit Note (RESOLVED_CREDITED)', '支持客户并生成贷项通知单') },
                  { value: 'RESOLVED_REJECTED', label: tr('Reject Dispute (RESOLVED_REJECTED)', '驳回争议') },
                ]}
              />
            </Form.Item>
            <Form.Item name="approvedCreditAmount" label={tr('Approved Credit Amount', '核准调减金额')}>
              <InputNumber min={0.01} precision={2} className="w-full" />
            </Form.Item>
            <Form.Item name="resolutionNote" label={tr('Resolution Notes', '裁定说明')}>
              <Input.TextArea rows={3} />
            </Form.Item>
          </Form>
        </Modal>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <div className="flex justify-between items-center">
          <strong className="text-[13.5px] text-v4-heading">
            {tr('Multi-Entity Legal Subsidiaries (Billing Entities)', '多法人结算主体（按国家/税号独立出账）')}
          </strong>
          <Button type="primary" size="small" onClick={() => setEntityModalOpen(true)}>
            {tr('+ New Entity', '+ 新增法人实体')}
          </Button>
        </div>
        <Table<any>
          rowKey="id"
          loading={loading}
          size="small"
          pagination={false}
          dataSource={entities}
          columns={[
            { title: tr('Code', '编码'), dataIndex: 'code', width: 120, render: (v) => <span className="v4-mono font-semibold">{v}</span> },
            { title: tr('Legal Name', '法人名称'), dataIndex: 'legalName' },
            { title: tr('Country', '国家'), dataIndex: 'countryCode', width: 90 },
            { title: tr('Tax Reg No', '税号 / VAT / ABN'), dataIndex: 'taxRegNo', width: 180, render: (v) => v || '—' },
            { title: tr('Currency', '默认币种'), dataIndex: 'defaultCurrency', width: 100 },
          ]}
        />
      </div>

      <div className="space-y-2">
        <div className="flex justify-between items-center">
          <strong className="text-[13.5px] text-v4-heading">
            {tr('Dated FX Rate History (ECB / OpenExchangeRates)', '历史汇率快照表（支持确定性账期重算）')}
          </strong>
          <Button size="small" onClick={() => void handleSyncFx()}>
            {tr('Sync FX Feed Now', '立即同步汇率快照')}
          </Button>
        </div>
        <Table<any>
          rowKey="id"
          loading={loading}
          size="small"
          dataSource={fxHistory}
          columns={[
            { title: tr('Effective Date', '生效日期'), dataIndex: 'effectiveDate', width: 140, render: (v) => String(v ?? '').slice(0, 10) },
            { title: tr('Currency', '币种'), dataIndex: 'currencyCode', width: 100, render: (v) => <Tag color="blue">{v}</Tag> },
            { title: tr('Rate to Base', '对本位币汇率'), dataIndex: 'rateToBase', width: 150, render: (v) => <span className="v4-mono">{Number(v).toFixed(6)}</span> },
            { title: tr('Source', '来源'), dataIndex: 'source', width: 140 },
          ]}
        />
      </div>

      <Modal title={tr('New Legal Billing Entity', '新增多法人结算主体')} open={entityModalOpen} onOk={() => void handleCreateEntity()} onCancel={() => setEntityModalOpen(false)} destroyOnHidden>
        <Form form={entityForm} layout="vertical">
          <Form.Item name="code" label={tr('Entity Code', '实体编码')} rules={[{ required: true }]}>
            <Input placeholder="CHERRY-US-LLC" />
          </Form.Item>
          <Form.Item name="legalName" label={tr('Legal Name', '法定全称')} rules={[{ required: true }]}>
            <Input placeholder="Cherry Fulfillment US LLC" />
          </Form.Item>
          <Form.Item name="countryCode" label={tr('Country ISO-2', '国家代码')} rules={[{ required: true }]}>
            <Select options={['CA', 'US', 'GB', 'AU', 'DE', 'FR', 'NL'].map((c) => ({ value: c, label: c }))} />
          </Form.Item>
          <Form.Item name="taxRegNo" label={tr('Tax / VAT / GST Registration No', '税号 / GST / VAT')}>
            <Input placeholder="EIN / VAT / ABN" />
          </Form.Item>
          <Form.Item name="defaultCurrency" label={tr('Default Currency', '默认结算币种')} initialValue="USD">
            <Select options={['CAD', 'USD', 'GBP', 'EUR', 'AUD'].map((c) => ({ value: c, label: c }))} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default GlobalFinancePanel;
