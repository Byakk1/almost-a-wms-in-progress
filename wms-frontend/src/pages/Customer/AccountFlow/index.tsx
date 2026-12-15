import React, { useCallback, useEffect, useState } from 'react';
import { Form, Input, InputNumber, Modal, Select } from 'antd';
import request from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  V4Card,
  V4DataTable,
  V4ExportButton,
  V4FilterBar,
  V4KpiCard,
  V4PageHeader,
  V4StatusPill,
  IconFinance,
  IconInbound,
  IconOutbound,
  IconPlus,
  type V4Column,
} from '../../../components/v4';

interface FlowItem {
  id: string;
  customerId: string;
  customerName: string;
  customerCode: string;
  type: 'topup' | 'deduction' | 'adjustment' | string;
  amount: number;
  description: string;
  createdAt: string;
}

interface CustomerOpt {
  id: string;
  name: string;
  balance: number;
}

const AccountFlow: React.FC = () => {
  const { tr } = useI18n();
  const canWrite = useCan('customer.transaction');

  const [customers, setCustomers] = useState<CustomerOpt[]>([]);
  const [rows, setRows] = useState<FlowItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);
  const [customerId, setCustomerId] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [totals, setTotals] = useState({ inflow: 0, outflow: 0, count: 0 });

  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();

  const loadCustomers = useCallback(async () => {
    try {
      const res: any = await request.get('/customers', { params: { pageSize: 200 } });
      setCustomers(
        (res?.data ?? []).map((c: any) => ({
          id: c.id,
          name: c.name,
          balance: Number(c.balance ?? 0),
        }))
      );
    } catch {
      // handled globally
    }
  }, []);

  const fetchFlows = useCallback(
    async (p = page, ps = pageSize, cid = customerId, t = typeFilter) => {
      setLoading(true);
      try {
        const res: any = await request.get('/customer-transactions', {
          params: {
            page: p,
            pageSize: ps,
            customerId: cid || undefined,
            type: t || undefined,
          },
        });
        const list: FlowItem[] = res?.data ?? [];
        const totalCount = res?.pagination?.total ?? list.length;
        setRows(list);
        setTotal(totalCount);
        setTotals({
          inflow: list.filter((r) => r.amount > 0).reduce((s, r) => s + r.amount, 0),
          outflow: list.filter((r) => r.amount < 0).reduce((s, r) => s + r.amount, 0),
          count: totalCount,
        });
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, customerId, typeFilter]
  );

  useEffect(() => {
    void loadCustomers();
  }, [loadCustomers]);

  useEffect(() => {
    void fetchFlows(page, pageSize, customerId, typeFilter);
  }, [page, pageSize, customerId, typeFilter, fetchFlows]);

  const submit = async () => {
    const vals = await form.validateFields();
    const amount = vals.type === 'deduction' ? -Math.abs(vals.amount) : vals.amount;
    setSaving(true);
    try {
      const res: any = await request.post('/customer-transactions', { ...vals, amount });
      message.success(
        `${res?.data?.customerName ?? ''} ${tr('Balance', '余额')} ${res?.data?.balanceBefore} → ${res?.data?.balanceAfter}`
      );
      setOpen(false);
      form.resetFields();
      void loadCustomers();
      void fetchFlows();
    } finally {
      setSaving(false);
    }
  };

  const columns: V4Column<FlowItem>[] = [
    {
      key: 'customerName',
      title: tr('Customer', '客户'),
      dataIndex: 'customerName',
      sortable: true,
      render: (r) => <span className="font-semibold text-v4-ink">{r.customerName || '—'}</span>,
    },
    {
      key: 'type',
      title: tr('Type', '交易类型'),
      dataIndex: 'type',
      render: (r) => (
        <V4StatusPill
          label={
            r.type === 'topup'
              ? tr('Top-up', '充值')
              : r.type === 'deduction'
                ? tr('Deduction', '扣款')
                : tr('Adjustment', '调整')
          }
          tone={r.type === 'topup' ? 'green' : r.type === 'deduction' ? 'red' : 'neutral'}
        />
      ),
    },
    {
      key: 'amount',
      title: tr('Amount', '金额'),
      dataIndex: 'amount',
      sortable: true,
      align: 'right',
      mono: true,
      render: (r) => (
        <span
          className="font-bold"
          style={{ color: r.amount < 0 ? 'var(--status-red)' : 'var(--status-green)' }}
        >
          {r.amount < 0 ? '-' : '+'}
          {Math.abs(r.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}
        </span>
      ),
    },
    {
      key: 'description',
      title: tr('Note', '备注'),
      dataIndex: 'description',
      render: (r) => <span className="text-v4-muted">{r.description || '—'}</span>,
    },
    {
      key: 'createdAt',
      title: tr('Timestamp', '发生时间'),
      dataIndex: 'createdAt',
      mono: true,
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Customer Account Ledger', '客户账户流水')}
        subtitle={tr(
          'Top-up, deduction, and balance adjustment ledger synchronized with customer accounts',
          '账户充值 / 扣款 / 调整记录，客户余额随流水同步变动'
        )}
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
        <V4KpiCard
          icon={<IconInbound size={22} />}
          value={`+${totals.inflow.toFixed(2)}`}
          label={tr('Page Inflow Total', '本页收入合计')}
          tone="green"
        />
        <V4KpiCard
          icon={<IconOutbound size={22} />}
          value={`-${Math.abs(totals.outflow).toFixed(2)}`}
          label={tr('Page Outflow Total', '本页支出合计')}
          tone="red"
        />
        <V4KpiCard
          icon={<IconFinance size={22} />}
          value={totals.count.toLocaleString()}
          label={tr('Total Ledger Entries', '流水总条数')}
          tone="primary"
        />
      </div>

      <V4Card>
        <V4DataTable
          columns={columns}
          dataSource={rows}
          rowKey="id"
          loading={loading}
          toolbar={
            <V4FilterBar
              filters={
                <>
                  <select
                    aria-label={tr('Customer', '客户')}
                    value={customerId}
                    onChange={(e) => {
                      setPage(1);
                      setCustomerId(e.target.value);
                    }}
                    className="v4-select"
                  >
                    <option value="">{tr('All Customers', '全部客户')}</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={tr('Type', '交易类型')}
                    value={typeFilter}
                    onChange={(e) => {
                      setPage(1);
                      setTypeFilter(e.target.value);
                    }}
                    className="v4-select"
                  >
                    <option value="">{tr('All Types', '全部类型')}</option>
                    <option value="topup">{tr('Top-up', '充值')}</option>
                    <option value="deduction">{tr('Deduction', '扣款')}</option>
                    <option value="adjustment">{tr('Adjustment', '调整')}</option>
                  </select>
                </>
              }
              onReset={() => {
                setCustomerId('');
                setTypeFilter('');
                setPage(1);
              }}
              onRefresh={() => void fetchFlows()}
              loading={loading}
              extra={
                <div className="flex items-center gap-2">
                  <V4ExportButton
                    entityType="ACCOUNT_FLOW"
                    supportedFormats={['XLSX', 'CSV']}
                    filters={{
                      customerId: customerId || undefined,
                      type: typeFilter || undefined,
                    }}
                    label={tr('Export Ledger', '导出流水')}
                  />
                  <button
                    type="button"
                    disabled={!canWrite}
                    onClick={() => setOpen(true)}
                    className="v4-btn-primary"
                  >
                    <IconPlus />
                    <span>{tr('Record Entry', '记一笔')}</span>
                  </button>
                </div>
              }
            />
          }
          pagination={{
            current: page,
            pageSize,
            total,
            onChange: (p, ps) => {
              setPage(p);
              setPageSize(ps);
            },
          }}
        />
      </V4Card>

      <Modal
        title={tr('Record Account Transaction', '登记账户流水')}
        open={open}
        onCancel={() => setOpen(false)}
        onOk={submit}
        confirmLoading={saving}
        destroyOnHidden
        okText={tr('Submit', '提交')}
      >
        <Form form={form} layout="vertical" initialValues={{ type: 'topup' }}>
          <Form.Item
            label={tr('Customer', '客户')}
            name="customerId"
            rules={[{ required: true, message: tr('Select customer', '请选择客户') }]}
          >
            <Select
              showSearch
              optionFilterProp="label"
              placeholder={tr('Select customer', '选择客户')}
              options={customers.map((c) => ({
                value: c.id,
                label: `${c.name} (${tr('Balance', '当前余额')} ${c.balance.toFixed(2)})`,
              }))}
            />
          </Form.Item>
          <Form.Item label={tr('Transaction Type', '交易类型')} name="type" rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'topup', label: tr('Top-up (+)', '充值（增加余额）') },
                { value: 'deduction', label: tr('Deduction (-)', '扣款（减少余额）') },
                { value: 'adjustment', label: tr('Adjustment (+/-)', '调整（按正负增减）') },
              ]}
            />
          </Form.Item>
          <Form.Item
            label={tr('Amount', '金额')}
            name="amount"
            rules={[{ required: true, message: tr('Enter amount', '请输入金额') }]}
            extra={tr(
              'Enter a positive number for deductions; adjustments accept negative values.',
              '扣款填正数即可，系统自动记为负数；调整可直接填负数'
            )}
          >
            <InputNumber style={{ width: '100%' }} step={0.01} placeholder="0.00" />
          </Form.Item>
          <Form.Item label={tr('Note', '备注')} name="description">
            <Input.TextArea rows={2} placeholder={tr('Wire transfer / monthly bill deduction...', '例如：银行转账充值 / 月度账单扣费')} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default AccountFlow;
