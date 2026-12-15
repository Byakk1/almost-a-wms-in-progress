import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, DatePicker, Drawer, Form, Input, Modal, Select, Space, Switch, Table, Tag } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import request from '../../utils/request';
import { useCan } from '../../router/permissions';
import BillDetailDrawer from './BillDetailDrawer';
import {
  errMsg,
  fmtDay,
  fmtMoney,
  listBills,
  listCustomerOptions,
  markBillPaid,
  remainingAmount,
  toNum,
} from './api';
import type { Bill, BillStatus, CustomerOption } from './api';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import {
  IconAlert,
  IconCalendar,
  IconFinance,
  IconOutbound,
  V4Card,
  V4DataTable,
  V4ExportButton,
  V4FilterBar,
  V4KpiCard,
  V4PageHeader,
  V4Segmented,
  V4StatusPill,
  type V4Column,
  type V4RowActionItem,
  type V4Tone,
} from '../../components/v4';

const STATUS_TONE: Record<BillStatus, V4Tone> = {
  unpaid: 'amber',
  partially_paid: 'primary',
  paid: 'green',
};

const BillingDashboard: React.FC = () => {
  const { tr } = useI18n();
  const canPay = useCan('bill.pay');
  const canFinalize = useCan('bill.finalize');

  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [drawerId, setDrawerId] = useState<string | null>(null);

  // Filter state
  const [customerId, setCustomerId] = useState<string | undefined>(undefined);
  const [periodVal, setPeriodVal] = useState<Dayjs | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [provisionalFilter, setProvisionalFilter] = useState<string>('');

  // Table pagination & data
  const [loading, setLoading] = useState(false);
  const [selectedBillIds, setSelectedBillIds] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [loaded, setLoaded] = useState<{ period: string | undefined; rows: Bill[]; total: number }>({
    period: undefined,
    rows: [],
    total: 0,
  });

  // Declarative Modal for marking paid (React 19 + antd 5 safe)
  const [payTarget, setPayTarget] = useState<Bill | null>(null);
  const [paying, setPaying] = useState(false);

  // Phase 4 (M6.5): Live Unbilled Preview & Bill Templates
  const [unbilledOpen, setUnbilledOpen] = useState(false);
  const [unbilledCustomerId, setUnbilledCustomerId] = useState<string | undefined>(undefined);
  const [unbilledPeriod, setUnbilledPeriod] = useState<Dayjs>(dayjs());
  const [unbilledLoading, setUnbilledLoading] = useState(false);
  const [unbilledData, setUnbilledData] = useState<any | null>(null);

  const [tplDrawerOpen, setTplDrawerOpen] = useState(false);
  const [billTemplates, setBillTemplates] = useState<any[]>([]);
  const [tplForm] = Form.useForm();

  const loadBillTemplates = async () => {
    const res: any = await request.get('/finance-ops/bill-templates').catch(() => ({ data: [] }));
    setBillTemplates(Array.isArray(res?.data) ? res.data : []);
  };

  const handlePreviewUnbilled = async () => {
    if (!unbilledCustomerId) {
      message.warning(tr('Please select a customer first', '请先选择要预览未出账费用的客户'));
      return;
    }
    setUnbilledLoading(true);
    try {
      const res: any = await request.get('/bills/unbilled', {
        params: { customerId: unbilledCustomerId, period: unbilledPeriod.format('YYYY-MM') },
      });
      setUnbilledData(res?.data ?? null);
    } finally {
      setUnbilledLoading(false);
    }
  };

  const handleCreateTemplate = async () => {
    const v = await tplForm.validateFields();
    await request.post('/finance-ops/bill-templates', v);
    message.success(tr('Bill template saved', '账单模板已保存'));
    tplForm.resetFields();
    void loadBillTemplates();
  };

  useEffect(() => {
    listCustomerOptions().then(setCustomers).catch(() => {});
  }, []);

  const customerOptions = useMemo(
    () => customers.map((c) => ({ value: c.id, label: c.code ? `${c.code} · ${c.name}` : c.name })),
    [customers],
  );

  const fetchBills = useCallback(
    async (
      p = page,
      ps = pageSize,
      cId = customerId,
      pVal = periodVal,
      st = statusFilter,
      prov = provisionalFilter,
    ) => {
      setLoading(true);
      try {
        const period: string | undefined = pVal ? dayjs(pVal).format('YYYY-MM') : undefined;
        const res = await listBills({
          customerId: cId || undefined,
          period,
          status: (st as BillStatus) || undefined,
          isProvisional: prov === '' ? undefined : prov === 'true',
          page: p,
          pageSize: ps,
        });
        const rows = res?.data ?? [];
        setLoaded({ period, rows, total: res?.pagination?.total ?? rows.length });
        setSelectedBillIds([]);
      } catch {
        setLoaded((prev) => ({ ...prev, rows: [] }));
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, customerId, periodVal, statusFilter, provisionalFilter],
  );

  useEffect(() => {
    void fetchBills(page, pageSize, customerId, periodVal, statusFilter, provisionalFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, customerId, periodVal, statusFilter, provisionalFilter]);

  const handleReset = () => {
    setCustomerId(undefined);
    setPeriodVal(null);
    setStatusFilter('');
    setProvisionalFilter('');
    setPage(1);
  };

  const kpi = useMemo(() => {
    const rows = loaded.rows;
    return {
      count: loaded.total,
      amount: rows.reduce((s, b) => s + toNum(b.amount), 0),
      unpaid: rows.reduce((s, b) => s + remainingAmount(b), 0),
      provisional: rows.filter((b) => b.isProvisional).length,
    };
  }, [loaded]);

  const doMarkPaid = async () => {
    if (!payTarget) return;
    setPaying(true);
    try {
      await markBillPaid(payTarget.id);
      message.success(tr('Marked as paid', '已标记为已付'));
      setPayTarget(null);
      void fetchBills();
    } catch (e: any) {
      message.error(errMsg(e));
    } finally {
      setPaying(false);
    }
  };

  const statusText = (s: BillStatus) => {
    if (s === 'paid') return tr('Paid', '已结清');
    if (s === 'partially_paid') return tr('Partially Paid', '部分已付');
    return tr('Unpaid', '待付款');
  };

  const columns: V4Column<Bill>[] = [
    {
      key: 'billNo',
      title: tr('Bill No.', '账单编号'),
      width: 175,
      mono: true,
      render: (r) => (
        <button
          type="button"
          onClick={() => setDrawerId(r.id)}
          className="v4-mono border-0 bg-transparent p-0 font-semibold text-v4-primary hover:underline cursor-pointer"
        >
          {r.billNo}
        </button>
      ),
    },
    {
      key: 'customer',
      title: tr('Customer', '客户'),
      render: (r) =>
        r.customer ? (
          <span>
            <span className="v4-mono text-[12px] text-v4-muted">{r.customer.code}</span>
            <span className="mx-1.5 text-v4-muted">·</span>
            <span className="font-medium text-v4-heading">{r.customer.name}</span>
          </span>
        ) : (
          <span className="v4-mono text-v4-muted">{r.customerId}</span>
        ),
    },
    {
      key: 'period',
      title: tr('Period', '账期'),
      width: 110,
      render: (r) => <V4StatusPill label={<span className="v4-mono">{r.period}</span>} tone="neutral" showDot={false} />,
    },
    {
      key: 'amount',
      title: tr('Amount', '金额'),
      width: 190,
      align: 'right',
      render: (r) => (
        <div>
          <div className="v4-mono font-bold text-v4-heading">{fmtMoney(r.amount)}</div>
          {r.status === 'partially_paid' && (
            <div className="v4-mono text-[11px] text-v4-muted">
              {tr('Paid', '已付')} {fmtMoney(r.paidAmount)} · {tr('Due', '待付')} {fmtMoney(remainingAmount(r))}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      width: 185,
      render: (r) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <V4StatusPill label={statusText(r.status)} tone={STATUS_TONE[r.status] ?? 'neutral'} />
          {r.isProvisional && <V4StatusPill label={tr('Provisional', '待确认')} tone="amber" />}
        </div>
      ),
    },
    {
      key: 'dueDate',
      title: tr('Due Date', '到期日'),
      width: 115,
      mono: true,
      render: (r) => fmtDay(r.dueDate),
    },
  ];

  const getRowActions = (r: Bill): V4RowActionItem[] => {
    const items: V4RowActionItem[] = [
      {
        key: 'view',
        label: tr('View Details', '查看'),
        onClick: () => setDrawerId(r.id),
      },
    ];
    if (canPay && r.status !== 'paid') {
      items.push({
        key: 'pay',
        label: tr('Mark as Paid', '标记已付'),
        onClick: () => setPayTarget(r),
      });
    }
    if (canFinalize && r.isProvisional) {
      items.push({
        key: 'finalize',
        label: tr('Finalize / Adjust', '补录/确认'),
        onClick: () => setDrawerId(r.id),
      });
    }
    return items;
  };

  const periodLabel = loaded.period ?? tr('All Periods', '全部账期');

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Customer Billing', '客户账单管理')}
        subtitle={tr(
          'Review monthly bills by customer and period, inspect line items & tax, and record payments',
          '按客户、账期查看月度账单；核对费用明细与税费，登记收款',
        )}
        extra={
          <Space>
            <V4ExportButton
              entityType="BILL"
              supportedFormats={['XLSX', 'PDF']}
              defaultFormat="XLSX"
              selectedIds={selectedBillIds}
              onSubmitted={() => setSelectedBillIds([])}
              filters={{
                customerId: customerId || undefined,
                period: periodVal ? dayjs(periodVal).format('YYYY-MM') : undefined,
                status: statusFilter || undefined,
                isProvisional: provisionalFilter === '' ? undefined : provisionalFilter === 'true',
              }}
              label={tr('Export Bills', '导出账单')}
            />
            <Button onClick={() => setUnbilledOpen(true)}>
              {tr('Unbilled Preview', '实时未出账预览')}
            </Button>
            <Button
              onClick={() => {
                setTplDrawerOpen(true);
                void loadBillTemplates();
              }}
            >
              {tr('Bill Templates', '账单模板配置')}
            </Button>
          </Space>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <V4KpiCard
          icon={<IconCalendar size={22} />}
          tone="primary"
          label={tr(`Bills · ${periodLabel}`, `本月账单数 · ${periodLabel}`)}
          value={kpi.count}
        />
        <V4KpiCard
          icon={<IconFinance size={22} />}
          tone="chart2"
          label={tr('Billed Total', '本月金额合计')}
          value={fmtMoney(kpi.amount)}
          subtext={tr('Currency per rate card', '币种以价卡为准')}
        />
        <V4KpiCard
          icon={<IconOutbound size={22} />}
          tone="amber"
          label={tr('Unpaid Balance', '待付款金额')}
          value={fmtMoney(kpi.unpaid)}
        />
        <V4KpiCard
          icon={<IconAlert size={22} />}
          tone="red"
          label={tr('Provisional Bills', '待确认账单数')}
          value={kpi.provisional}
        />
      </div>

      <V4Card
        title={tr('Billing Ledger', '账单列表')}
        extra={
          <V4Segmented
            value={statusFilter}
            onChange={(v) => {
              setStatusFilter(v);
              setPage(1);
            }}
            options={[
              { value: '', label: tr('All', '全部') },
              { value: 'unpaid', label: tr('Unpaid', '待付款') },
              { value: 'partially_paid', label: tr('Partial', '部分已付') },
              { value: 'paid', label: tr('Paid', '已结清') },
            ]}
          />
        }
      >
        <V4FilterBar
          className="mb-4"
          loading={loading}
          onRefresh={() => void fetchBills()}
          onReset={handleReset}
          filters={
            <>
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                style={{ minWidth: 220 }}
                value={customerId}
                onChange={(v) => {
                  setCustomerId(v);
                  setPage(1);
                }}
                options={customerOptions}
                placeholder={tr('All customers', '全部客户')}
              />
              <DatePicker
                picker="month"
                format="YYYY-MM"
                style={{ width: 150 }}
                value={periodVal}
                onChange={(v) => {
                  setPeriodVal(v);
                  setPage(1);
                }}
                placeholder={tr('Select month', '选择月份')}
              />
              <select
                aria-label={tr('Provisional filter', '待确认筛选')}
                value={provisionalFilter}
                onChange={(e) => {
                  setProvisionalFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select"
              >
                <option value="">{tr('All Confirmation States', '全部确认状态')}</option>
                <option value="true">{tr('Provisional Only', '仅待确认')}</option>
                <option value="false">{tr('Finalized Only', '仅已确认')}</option>
              </select>
            </>
          }
        />

        <V4DataTable<Bill>
          columns={columns}
          dataSource={loaded.rows}
          rowKey="id"
          loading={loading}
          rowSelection={{
            selectedKeys: selectedBillIds,
            onChange: setSelectedBillIds,
          }}
          onRowClick={(r) => setDrawerId(r.id)}
          rowActions={getRowActions}
          pagination={{
            current: page,
            pageSize,
            total: loaded.total,
            onChange: (p, ps) => {
              setPage(p);
              setPageSize(ps);
            },
          }}
        />
      </V4Card>

      <BillDetailDrawer
        billId={drawerId}
        onClose={() => setDrawerId(null)}
        onChanged={() => void fetchBills()}
      />

      <Modal
        open={!!payTarget}
        title={tr(
          `Mark bill ${payTarget?.billNo ?? ''} as paid?`,
          `标记账单 ${payTarget?.billNo ?? ''} 为已付？`,
        )}
        onCancel={() => setPayTarget(null)}
        okText={tr('Confirm Payment', '确认收款')}
        cancelText={tr('Cancel', '取消')}
        confirmLoading={paying}
        onOk={doMarkPaid}
        destroyOnHidden
      >
        {payTarget?.status === 'partially_paid'
          ? tr(
              `This bill has ${fmtMoney(payTarget.paidAmount)} already paid. Confirming will collect the remaining ${fmtMoney(remainingAmount(payTarget))}, update the customer balance, and mark the bill as Paid.`,
              `该账单已付 ${fmtMoney(payTarget.paidAmount)}，本次将补收尾款 ${fmtMoney(remainingAmount(payTarget))} 并更新客户余额，标记为已结清。`,
            )
          : payTarget?.isProvisional
            ? tr(
                `This bill still has provisional items. Confirm payment for the current amount ${fmtMoney(payTarget.amount)}?`,
                `该账单仍有待确认项，确认按当前金额 ${fmtMoney(payTarget.amount)} 记收款？`,
              )
            : tr(
                `This will record a payment of ${fmtMoney(payTarget?.amount)} and update the customer balance.`,
                `将记录一笔 ${fmtMoney(payTarget?.amount)} 的收款并更新客户余额。`,
              )}
      </Modal>
      <Modal
        title={tr('Real-Time Unbilled Charges Preview (M6.5)', '实时未出账费用预览')}
        open={unbilledOpen}
        onCancel={() => setUnbilledOpen(false)}
        footer={null}
        width={780}
      >
        <Space className="mb-4 flex-wrap">
          <Select
            showSearch
            optionFilterProp="label"
            style={{ width: 240 }}
            value={unbilledCustomerId}
            onChange={setUnbilledCustomerId}
            options={customerOptions}
            placeholder={tr('Select customer', '选择客户')}
          />
          <DatePicker
            picker="month"
            format="YYYY-MM"
            value={unbilledPeriod}
            onChange={(v) => v && setUnbilledPeriod(v)}
          />
          <Button type="primary" loading={unbilledLoading} onClick={() => void handlePreviewUnbilled()}>
            {tr('Calculate Unbilled', '计算实时未出账')}
          </Button>
        </Space>
        {unbilledData && (
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-lg bg-slate-50 p-3 dark:bg-slate-800/60">
              <span>
                {unbilledData.customer?.code} · {unbilledData.customer?.name} ({unbilledData.period})
                {unbilledData.alreadyBilled && <Tag color="green" className="ml-2">{tr('Already Billed', '已出账')}</Tag>}
              </span>
              <strong>{tr('Preview Total', '预计合计')}: {fmtMoney(unbilledData.total)}</strong>
            </div>
            <Table<any>
              rowKey={(r, i) => `${r.kind || 'BASE'}-${r.feeType}-${i}`}
              size="small"
              pagination={false}
              dataSource={unbilledData.lines ?? []}
              columns={[
                { title: tr('Fee Type', '费用项'), dataIndex: 'feeType', width: 150 },
                { title: tr('Description', '说明'), dataIndex: 'description' },
                { title: tr('Qty', '数量'), dataIndex: 'qty', width: 85 },
                { title: tr('Amount', '金额'), dataIndex: 'totalAmount', width: 110, render: (v) => fmtMoney(v) },
              ]}
            />
          </div>
        )}
      </Modal>

      <Drawer
        title={tr('Invoice / Bill Templates (M6.5)', '账单模板配置')}
        open={tplDrawerOpen}
        onClose={() => setTplDrawerOpen(false)}
        width={620}
      >
        <Table<any>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={billTemplates}
          className="mb-6"
          columns={[
            { title: tr('Code', '编码'), dataIndex: 'code', width: 140 },
            { title: tr('Name', '模板名'), dataIndex: 'name' },
            { title: tr('Terms', '付款条款'), dataIndex: 'paymentTerms', width: 120 },
            { title: tr('Default', '默认'), dataIndex: 'isDefault', width: 80, render: (v) => (v ? <Tag color="green">YES</Tag> : '—') },
          ]}
        />
        <Form form={tplForm} layout="vertical" onFinish={() => void handleCreateTemplate()}>
          <Form.Item name="code" label={tr('Template Code', '模板编码')} rules={[{ required: true }]}>
            <Input placeholder="CAD_STD_NET30" />
          </Form.Item>
          <Form.Item name="name" label={tr('Template Name', '模板名称')} rules={[{ required: true }]}>
            <Input placeholder="Enterprise Net-30 Statement" />
          </Form.Item>
          <Form.Item name="headerTitle" label={tr('Invoice Header Title', '账单抬头')} initialValue="Monthly Logistics Statement">
            <Input />
          </Form.Item>
          <Form.Item name="paymentTerms" label={tr('Payment Terms', '付款条款')} initialValue="Net 15 Days">
            <Input />
          </Form.Item>
          <Form.Item name="footerNote" label={tr('Footer Note', '页脚说明')}>
            <Input.TextArea rows={2} />
          </Form.Item>
          <Form.Item name="isDefault" label={tr('Set as Default', '设为默认模板')} valuePropName="checked">
            <Switch />
          </Form.Item>
          <Button type="primary" htmlType="submit">
            {tr('Save Bill Template', '保存账单模板')}
          </Button>
        </Form>
      </Drawer>
    </div>
  );
};

export default BillingDashboard;
