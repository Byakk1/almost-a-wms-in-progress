import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  DatePicker,
  Form,
  InputNumber,
  Select,
  Table,
} from 'antd';
import {
  CameraOutlined,
  DeleteOutlined,
  FileTextOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import type { Dayjs } from 'dayjs';
import { useCan } from '../../../router/permissions';
import BillDetailDrawer from '../../Billing/BillDetailDrawer';
import {
  errMsg,
  fmtDay,
  fmtMoney,
  generateBill,
  httpStatus,
  listBills,
  listCustomerOptions,
  listStorageSnapshots,
  runStorageSnapshot,
  toNum,
} from '../../Billing/api';
import type { Bill, BillDetail, BillStatus, CustomerOption, StorageSnapshotDay } from '../../Billing/api';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  IconAlert,
  IconFinance,
  IconMasterData,
  IconRefresh,
  V4Card,
  V4DataTable,
  V4KpiCard,
  V4PageHeader,
  V4StatusPill,
  type V4Column,
  type V4Tone,
} from '../../../components/v4';

interface GenForm {
  customerId: string;
  period: Dayjs;
  actuals?: { code: string; amount: number }[];
}

const STATUS_TONE: Record<BillStatus, V4Tone> = {
  unpaid: 'amber',
  partially_paid: 'primary',
  paid: 'green',
};

const BillingGeneration: React.FC = () => {
  const { tr } = useI18n();
  const canGenerate = useCan('bill.generate');
  const canViewSnapshots = useCan(['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'FINANCE']);
  const canRunSnapshot = useCan(['SUPER_ADMIN', 'WAREHOUSE_ADMIN']);
  const [form] = Form.useForm<GenForm>();
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [generating, setGenerating] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<{ id: string; initial: BillDetail | null } | null>(null);

  const [loaded, setLoaded] = useState<Bill[]>([]);
  const [loadingBills, setLoadingBills] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);

  const [snapshots, setSnapshots] = useState<StorageSnapshotDay[]>([]);
  const [loadingSnaps, setLoadingSnaps] = useState(false);
  const [runningSnap, setRunningSnap] = useState(false);

  const watchedCustomer = Form.useWatch('customerId', form);
  const watchedPeriod = Form.useWatch('period', form);
  const periodStr = watchedPeriod ? dayjs(watchedPeriod).format('YYYY-MM') : undefined;

  // Pass-through actual surcharge codes allowed at generation time (FUEL at launch).
  const actualCodeOptions = useMemo(
    () => [
      {
        value: 'FUEL',
        label: tr('FUEL · Fuel Surcharge (Pass-through)', 'FUEL · 燃油附加费（实报实销）'),
      },
    ],
    [tr],
  );

  useEffect(() => {
    listCustomerOptions().then(setCustomers).catch(() => {});
  }, []);

  const loadSnapshots = useCallback(
    async (period: string) => {
      if (!canViewSnapshots) return;
      setLoadingSnaps(true);
      try {
        const res = await listStorageSnapshots(period);
        setSnapshots(res?.data ?? []);
      } catch {
        setSnapshots([]);
      } finally {
        setLoadingSnaps(false);
      }
    },
    [canViewSnapshots],
  );

  const fetchBills = useCallback(
    async (p = page, ps = pageSize) => {
      setLoadingBills(true);
      try {
        const res = await listBills({
          customerId: watchedCustomer || undefined,
          period: periodStr,
          page: p,
          pageSize: ps,
        });
        const rows = res?.data ?? [];
        setLoaded(rows);
        setTotal(res?.pagination?.total ?? rows.length);
      } catch {
        setLoaded([]);
        setTotal(0);
      } finally {
        setLoadingBills(false);
      }
    },
    [watchedCustomer, periodStr, page, pageSize],
  );

  useEffect(() => {
    setPage(1);
    void fetchBills(1, pageSize);
    if (periodStr) void loadSnapshots(periodStr);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchedCustomer, periodStr, loadSnapshots]);

  const handlePageChange = (nextPage: number, nextPageSize: number) => {
    setPage(nextPage);
    setPageSize(nextPageSize);
    void fetchBills(nextPage, nextPageSize);
  };

  const handleRunSnapshot = async () => {
    setRunningSnap(true);
    try {
      const res = await runStorageSnapshot();
      const d = res?.data;
      if (d?.taken) {
        message.success(
          tr(
            `Snapshot ${d.snapshotDate} captured (${d.rowCount} rows)`,
            `今日快照 ${d.snapshotDate} 已采集（${d.rowCount} 行）`,
          ),
        );
      } else {
        message.info(
          tr(
            `Snapshot ${d?.snapshotDate ?? ''} already exists (${d?.rowCount ?? 0} rows)`,
            `今日快照 ${d?.snapshotDate ?? ''} 已存在（${d?.rowCount ?? 0} 行）`,
          ),
        );
      }
      if (periodStr) await loadSnapshots(periodStr);
    } catch (e: any) {
      message.error(errMsg(e));
    } finally {
      setRunningSnap(false);
    }
  };

  const snapSummary = useMemo(() => {
    const todayUtc = new Date().toISOString().slice(0, 10);
    const taken = snapshots.filter((d) => d.taken).length;
    const pastMissing = snapshots.filter((d) => !d.taken && d.date < todayUtc).length;
    return { taken, total: snapshots.length, pastMissing, todayUtc };
  }, [snapshots]);

  const customerOptions = useMemo(
    () => customers.map((c) => ({ value: c.id, label: c.code ? `${c.code} · ${c.name}` : c.name })),
    [customers],
  );

  const kpi = useMemo(
    () => ({
      customers: new Set(loaded.map((b) => b.customerId)).size,
      amount: loaded.reduce((s, b) => s + toNum(b.amount), 0),
      provisional: loaded.filter((b) => b.isProvisional).length,
    }),
    [loaded],
  );

  const statusText = (s: BillStatus) => {
    if (s === 'paid') return tr('Paid', '已结清');
    if (s === 'partially_paid') return tr('Partially Paid', '部分已付');
    return tr('Unpaid', '待付款');
  };

  const submit = async () => {
    setConflict(null);
    setGenerating(true);
    try {
      const v = await form.validateFields();
      const actuals = (v.actuals ?? [])
        .filter((a) => a && a.code && a.amount !== undefined && a.amount !== null)
        .map((a) => ({ code: a.code, amount: Number(a.amount) }));
      const res = await generateBill({
        customerId: v.customerId,
        period: dayjs(v.period).format('YYYY-MM'),
        actuals: actuals.length ? actuals : undefined,
      });
      const bill = res?.data;
      message.success(
        tr(`Bill generated: ${bill?.billNo ?? ''}`, `已生成账单 ${bill?.billNo ?? ''}`),
      );
      void fetchBills(page, pageSize);
      if (bill?.id) setDrawer({ id: bill.id, initial: bill });
    } catch (e: any) {
      if (e?.errorFields) return;
      if (httpStatus(e) === 409) {
        setConflict(
          errMsg(
            e,
            tr(
              'A bill already exists for this customer and period',
              '该客户该账期的账单已存在',
            ),
          ),
        );
      } else {
        message.error(errMsg(e));
      }
    } finally {
      setGenerating(false);
    }
  };

  const columns: V4Column<Bill>[] = [
    {
      key: 'billNo',
      title: tr('Bill No.', '账单编号'),
      width: 180,
      mono: true,
      render: (r) => (
        <button
          type="button"
          onClick={() => setDrawer({ id: r.id, initial: null })}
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
      width: 140,
      align: 'right',
      render: (r) => <span className="v4-mono font-bold text-v4-heading">{fmtMoney(r.amount)}</span>,
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      width: 170,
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
    {
      key: 'createdAt',
      title: tr('Generated At', '生成时间'),
      width: 170,
      mono: true,
      render: (r) =>
        r.createdAt ? new Date(r.createdAt).toLocaleString('zh-CN', { hour12: false }) : '—',
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Generate Monthly Bills', '月度账单生成')}
        subtitle={tr(
          'Select customer and billing period to generate monthly bills from rate cards, tax rates, and surcharges',
          '选择客户与账期，按价卡、税率与附加费规则生成当月账单；生成后可在客户账单管理中登记收款',
        )}
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <V4KpiCard
          icon={<IconMasterData size={22} />}
          tone="primary"
          label={tr(
            `Billed Customers · ${periodStr ?? 'All Periods'}`,
            `本期已出账客户数 · ${periodStr ?? '全部账期'}`,
          )}
          value={kpi.customers}
        />
        <V4KpiCard
          icon={<IconFinance size={22} />}
          tone="chart2"
          label={tr('Period Billed Total', '本期出账合计')}
          value={fmtMoney(kpi.amount)}
          subtext={tr('Currency per rate card', '币种以价卡为准')}
        />
        <V4KpiCard
          icon={<IconAlert size={22} />}
          tone="amber"
          label={tr('Provisional Bills', '待确认账单数')}
          value={kpi.provisional}
        />
      </div>

      {canViewSnapshots && periodStr && (
        <V4Card
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>{tr(`Daily Storage Snapshots · ${periodStr}`, `仓储日快照覆盖 · ${periodStr}`)}</span>
              <V4StatusPill
                label={tr(
                  `${snapSummary.taken} / ${snapSummary.total} days`,
                  `已拍 ${snapSummary.taken} / ${snapSummary.total} 天`,
                )}
                tone="primary"
                showDot={false}
              />
              {snapSummary.pastMissing > 0 && (
                <V4StatusPill
                  label={tr(
                    `${snapSummary.pastMissing} past missing`,
                    `过去缺拍 ${snapSummary.pastMissing} 天`,
                  )}
                  tone="red"
                />
              )}
            </span>
          }
          extra={
            canRunSnapshot && (
              <button
                type="button"
                disabled={runningSnap}
                onClick={handleRunSnapshot}
                className="v4-btn-ghost h-8 px-3.5 text-[12px]"
              >
                <CameraOutlined />
                <span>{tr('Capture Today Snapshot', '立即补拍今日快照')}</span>
              </button>
            )
          }
        >
          {loadingSnaps && snapshots.length === 0 ? (
            <div className="h-8 animate-pulse rounded-full bg-v4-elevated" />
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {snapshots.map((d) => {
                const dayNum = d.date.slice(8, 10);
                const tone: V4Tone = d.taken
                  ? 'green'
                  : d.date < snapSummary.todayUtc
                    ? 'red'
                    : 'neutral';
                return (
                  <span
                    key={d.date}
                    title={
                      d.taken
                        ? tr(`${d.date}: captured (${d.rowCount ?? 0} rows)`, `${d.date}：已拍 ${d.rowCount ?? 0} 行`)
                        : tr(`${d.date}: not captured`, `${d.date}：未拍`)
                    }
                  >
                    <V4StatusPill
                      label={<span className="v4-mono">{dayNum}</span>}
                      tone={tone}
                      showDot={false}
                      className="min-w-[34px] justify-center"
                    />
                  </span>
                );
              })}
            </div>
          )}
        </V4Card>
      )}

      <V4Card
        title={tr('Generate Bill', '生成账单')}
        subtitle={tr(
          'Select customer, period, and optional per-order pass-through surcharges',
          '选择客户与自然月账期，可选填写每单均摊实报实销附加费',
        )}
      >
        {!canGenerate && (
          <Alert
            type="info"
            showIcon
            className="mb-4"
            message={tr(
              'Your role can view bills but cannot generate new ones',
              '当前角色只能查看账单，不能生成',
            )}
          />
        )}
        {conflict && (
          <Alert
            type="warning"
            showIcon
            closable
            className="mb-4"
            message={tr('Bill Already Exists', '账单已存在')}
            description={conflict}
            onClose={() => setConflict(null)}
            data-testid="gen-conflict"
          />
        )}
        <Form<GenForm>
          form={form}
          layout="vertical"
          name="gen"
          initialValues={{ period: dayjs().subtract(1, 'month') }}
          disabled={!canGenerate}
        >
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
            <div className="md:col-span-5">
              <Form.Item
                name="customerId"
                label={tr('Customer', '客户')}
                rules={[{ required: true, message: tr('Please select a customer', '请选择客户') }]}
              >
                <Select
                  showSearch
                  optionFilterProp="label"
                  options={customerOptions}
                  placeholder={tr('Select customer', '选择客户')}
                />
              </Form.Item>
            </div>
            <div className="md:col-span-3">
              <Form.Item
                name="period"
                label={tr('Billing Period', '账期')}
                rules={[{ required: true, message: tr('Please select period', '请选择账期') }]}
                extra={tr('Calendar month', '按自然月出账')}
              >
                <DatePicker picker="month" format="YYYY-MM" style={{ width: '100%' }} allowClear={false} />
              </Form.Item>
            </div>
            <div className="md:col-span-4">
              <Form.Item label=" " colon={false}>
                <Button
                  type="primary"
                  icon={<FileTextOutlined />}
                  loading={generating}
                  onClick={submit}
                  block
                  disabled={!canGenerate}
                  size="large"
                >
                  {tr('Generate Bill', '生成账单')}
                </Button>
              </Form.Item>
            </div>
          </div>

          <Form.List name="actuals">
            {(fields, { add, remove }) => (
              <div className="mt-2 rounded-[16px] border border-v4-border bg-v4-elevated p-4">
                <div className="mb-2.5 flex flex-wrap items-baseline gap-2">
                  <span className="text-[13px] font-semibold text-v4-heading">
                    {tr('Pass-through Actuals (Per-Order Average)', '实报实销金额（每单均摊）')}
                  </span>
                  <span className="text-[12px] text-v4-muted">
                    {tr(
                      'Optional. Enter per-order amount (total = unit amount × monthly shipped orders, then taxed); leave blank to generate as Provisional and finalize later.',
                      '可选。填写每单均摊的实报实销金额（系统将按「单笔均摊金额 × 本月出库笔数」汇总并计税）；留空则账单生成为「待确认」，之后再补录。',
                    )}
                  </span>
                </div>
                <Table
                  size="small"
                  pagination={false}
                  rowKey={(f: any, idx?: number) => `${f.key}-${idx ?? 0}`}
                  dataSource={fields}
                  locale={{ emptyText: tr('No pass-through items added', '未填写实报实销金额') }}
                  columns={[
                    {
                      title: tr('Code', '编码'),
                      width: 280,
                      render: (_: unknown, f: any) => (
                        <Form.Item
                          name={[f.name, 'code']}
                          style={{ margin: 0 }}
                          rules={[{ required: true, message: tr('Select code', '请选择编码') }]}
                        >
                          <Select options={actualCodeOptions} placeholder={tr('Select code', '选择编码')} />
                        </Form.Item>
                      ),
                    },
                    {
                      title: tr('Per-Order Amount', '每单均摊金额'),
                      width: 200,
                      render: (_: unknown, f: any) => (
                        <Form.Item
                          name={[f.name, 'amount']}
                          style={{ margin: 0 }}
                          rules={[
                            {
                              required: true,
                              type: 'number',
                              min: 0,
                              message: tr('Enter amount ≥ 0', '请填写 ≥ 0 的金额'),
                            },
                          ]}
                        >
                          <InputNumber style={{ width: '100%' }} min={0} precision={2} placeholder="0.00" />
                        </Form.Item>
                      ),
                    },
                    {
                      title: '',
                      width: 60,
                      render: (_: unknown, f: any) => (
                        <Button
                          type="text"
                          danger
                          size="small"
                          icon={<DeleteOutlined />}
                          onClick={() => remove(f.name)}
                        />
                      ),
                    },
                  ]}
                />
                <Button
                  type="dashed"
                  icon={<PlusOutlined />}
                  className="mt-3"
                  size="small"
                  disabled={fields.length >= actualCodeOptions.length}
                  onClick={() => add({ code: 'FUEL' })}
                >
                  {tr('Add Pass-through Item', '添加实报实销项')}
                </Button>
              </div>
            )}
          </Form.List>
        </Form>
      </V4Card>

      <V4Card
        title={tr('Generated Bills', '已生成账单')}
        subtitle={
          watchedCustomer || periodStr
            ? tr('Filtered by customer / period selected above', '按上方客户 / 账期筛选')
            : tr('All generated bills', '全部账单')
        }
        extra={
          <button
            type="button"
            onClick={() => void fetchBills(page, pageSize)}
            className="v4-btn-ghost h-8 px-3.5 text-[12px]"
          >
            <IconRefresh className={loadingBills ? 'animate-spin' : ''} />
            <span>{tr('Refresh', '刷新')}</span>
          </button>
        }
      >
        <V4DataTable<Bill>
          columns={columns}
          dataSource={loaded}
          rowKey={(r, i) => `${r.id}-${i}`}
          loading={loadingBills}
          rowActions={(r) => [
            {
              key: 'view',
              label: tr('View Details', '查看'),
              onClick: () => setDrawer({ id: r.id, initial: null }),
            },
          ]}
          pagination={{
            current: page,
            pageSize,
            total,
            onChange: handlePageChange,
          }}
        />
      </V4Card>

      <BillDetailDrawer
        billId={drawer?.id ?? null}
        initial={drawer?.initial ?? null}
        onClose={() => setDrawer(null)}
        onChanged={() => void fetchBills(page, pageSize)}
      />
    </div>
  );
};

export default BillingGeneration;
