import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Descriptions,
  Divider,
  Drawer,
  Empty,
  Form,
  InputNumber,
  Modal,
  Space,
  Table,
} from 'antd';
import { FileTextOutlined } from '@ant-design/icons';
import { useCan } from '../../router/permissions';
import {
  CONFIRMATION_TRIGGERS,
  KIND_ORDER,
  errMsg,
  finalizeBill,
  fmtDay,
  fmtMoney,
  fmtTime,
  getBill,
  markBillPaid,
  normalizeKind,
  remainingAmount,
  toNum,
} from './api';
import type { BillDetail, BillItem, BillItemKind, BillStatus, ConfirmationCode } from './api';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import { V4ExportButton, V4StatusPill, type V4Tone } from '../../components/v4';

interface Props {
  /** Bill to show; null closes the drawer. */
  billId: string | null;
  /** When the caller already holds the full bill (just generated), pass it to
      skip the first GET; the drawer still re-fetches after any mutation. */
  initial?: BillDetail | null;
  onClose: () => void;
  /** Called after mark-paid / finalize succeed so the list behind can reload. */
  onChanged?: () => void;
}

type Group = { kind: Exclude<BillItemKind, null>; rows: BillItem[]; subtotal: number };

const STATUS_TONE: Record<BillStatus, V4Tone> = {
  unpaid: 'amber',
  partially_paid: 'primary',
  paid: 'green',
};

const groupLines = (items: BillItem[]): Group[] => {
  const byKind = new Map<Exclude<BillItemKind, null>, BillItem[]>();
  for (const it of items) {
    const k = normalizeKind(it.kind);
    if (!byKind.has(k)) byKind.set(k, []);
    byKind.get(k)!.push(it);
  }
  return KIND_ORDER.filter((k) => byKind.has(k)).map((k) => {
    const rows = byKind.get(k)!;
    return { kind: k, rows, subtotal: rows.reduce((s, r) => s + toNum(r.totalAmount), 0) };
  });
};

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

const BillDetailDrawer: React.FC<Props> = ({ billId, initial, onClose, onChanged }) => {
  const { tr } = useI18n();
  const canPay = useCan('bill.pay');
  const canFinalize = useCan('bill.finalize');
  const [bill, setBill] = useState<BillDetail | null>(initial ?? null);
  const [loading, setLoading] = useState(false);
  const [paying, setPaying] = useState(false);
  const [finalizeOpen, setFinalizeOpen] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [finalizeForm] = Form.useForm();
  const [payConfirmOpen, setPayConfirmOpen] = useState(false);

  const load = useCallback(async () => {
    if (!billId) return;
    setLoading(true);
    try {
      const res = await getBill(billId);
      setBill(res?.data ?? null);
    } catch {
      // interceptor toasts HTTP error; keep current data
    } finally {
      setLoading(false);
    }
  }, [billId]);

  useEffect(() => {
    if (!billId) {
      setBill(null);
      return;
    }
    if (initial && initial.id === billId) setBill(initial);
    else void load();
  }, [billId, initial, load]);

  const groups = useMemo(() => groupLines(bill?.items ?? []), [bill]);
  const linesTotal = useMemo(() => round2(groups.reduce((s, g) => s + g.subtotal, 0)), [groups]);
  const billAmount = toNum(bill?.amount);
  const totalMismatch = bill ? Math.abs(linesTotal - billAmount) > 0.005 : false;

  const warnings = useMemo(() => bill?.warnings ?? [], [bill?.warnings]);
  const pendingSurcharges = useMemo(
    () => (bill?.items ?? []).filter((it) => normalizeKind(it.kind) === 'SURCHARGE' && it.isProvisional),
    [bill],
  );
  const hasUnpricedProvisional = useMemo(
    () => (bill?.items ?? []).some((it) => normalizeKind(it.kind) === 'UNPRICED' && it.isProvisional),
    [bill],
  );
  const applicableConfirmations = useMemo(
    () =>
      CONFIRMATION_TRIGGERS.filter((t) =>
        t.code === 'UNPRICED_WAIVED'
          ? hasUnpricedProvisional
          : warnings.some((w) => w.includes(t.needle)),
      ),
    [warnings, hasUnpricedProvisional],
  );

  const afterMutation = async () => {
    await load();
    onChanged?.();
  };

  const confirmMarkPaid = () => {
    if (bill) setPayConfirmOpen(true);
  };

  const doMarkPaid = async () => {
    if (!bill) return;
    setPaying(true);
    try {
      await markBillPaid(bill.id);
      message.success(tr('Marked as paid', '已标记为已付'));
      setPayConfirmOpen(false);
      await afterMutation();
    } catch (e: any) {
      message.error(errMsg(e));
    } finally {
      setPaying(false);
    }
  };

  const openFinalize = () => {
    finalizeForm.resetFields();
    setFinalizeOpen(true);
  };

  const submitFinalize = async () => {
    if (!bill) return;
    setFinalizing(true);
    try {
      const v = await finalizeForm.validateFields();
      const actuals = pendingSurcharges.map((it) => ({
        code: it.feeType,
        amount: Number(v[`actual_${it.id}`]),
      }));
      const confirmations = applicableConfirmations
        .filter((t) => v[`confirm_${t.code}`])
        .map((t) => t.code) as ConfirmationCode[];
      await finalizeBill(bill.id, {
        actuals: actuals.length ? actuals : undefined,
        confirmations: confirmations.length ? confirmations : undefined,
      });
      message.success(tr('Bill finalized successfully', '已补录并确认'));
      setFinalizeOpen(false);
      await afterMutation();
    } catch (e: any) {
      if (e?.errorFields) return;
      message.error(errMsg(e));
    } finally {
      setFinalizing(false);
    }
  };

  const statusLabel = (s: BillStatus) => {
    if (s === 'paid') return tr('Paid', '已结清');
    if (s === 'partially_paid') return tr('Partially Paid', '部分已付');
    return tr('Unpaid', '待付款');
  };

  const kindLabel = (k: Exclude<BillItemKind, null>) => {
    if (k === 'BASE') return tr('Base Charges', '基础费用');
    if (k === 'SURCHARGE') return tr('Surcharges', '附加费');
    if (k === 'TAX') return tr('Taxes', '税费');
    return tr('Unpriced / Manual Review', '待人工核价');
  };

  const lineColumns = [
    {
      title: tr('Fee Item', '费用项'),
      dataIndex: 'feeType',
      width: 160,
      render: (v: string) => <span className="v4-mono text-[12.5px] font-medium">{v}</span>,
    },
    {
      title: tr('Description', '说明'),
      dataIndex: 'description',
      ellipsis: true,
      render: (v: string, r: BillItem) => (
        <Space size={6}>
          <span>{v || '—'}</span>
          {r.isProvisional && <V4StatusPill label={tr('Pending Input', '待录入')} tone="amber" />}
        </Space>
      ),
    },
    {
      title: tr('Qty', '数量'),
      dataIndex: 'qty',
      width: 80,
      align: 'right' as const,
      render: (v: number | string) => <span className="v4-mono">{toNum(v)}</span>,
    },
    {
      title: tr('Unit Price', '单价'),
      dataIndex: 'unitPrice',
      width: 110,
      align: 'right' as const,
      render: (v: number | string) => <span className="v4-mono">{fmtMoney(v)}</span>,
    },
    {
      title: tr('Amount', '金额'),
      dataIndex: 'totalAmount',
      width: 120,
      align: 'right' as const,
      render: (v: number | string) => <span className="v4-mono font-bold text-v4-heading">{fmtMoney(v)}</span>,
    },
  ];

  return (
    <Drawer
      open={!!billId}
      onClose={onClose}
      width={880}
      destroyOnHidden
      loading={loading && !bill}
      title={
        bill ? (
          <div className="flex flex-wrap items-center gap-2">
            <FileTextOutlined className="text-v4-primary" />
            <span className="v4-mono font-bold text-v4-heading">{bill.billNo}</span>
            <V4StatusPill label={statusLabel(bill.status)} tone={STATUS_TONE[bill.status] ?? 'neutral'} />
            {bill.isProvisional && <V4StatusPill label={tr('Provisional', '待确认')} tone="amber" />}
          </div>
        ) : (
          tr('Bill Details', '账单详情')
        )
      }
      extra={
        bill && (
          <Space>
            <V4ExportButton
              entityType="BILL"
              filters={{ billId: bill.id }}
              supportedFormats={['PDF', 'XLSX']}
              defaultFormat="PDF"
              label={tr('Export Statement', '导出对账单')}
            />
            {canFinalize && bill.isProvisional && (
              <Button onClick={openFinalize}>{tr('Finalize / Adjust', '补录 / 确认')}</Button>
            )}
            {canPay && bill.status !== 'paid' && (
              <Button type="primary" loading={paying} onClick={confirmMarkPaid}>
                {tr('Mark as Paid', '标记已付')}
              </Button>
            )}
          </Space>
        )
      }
    >
      {!bill ? (
        loading ? null : <Empty />
      ) : (
        <>
          <Descriptions size="small" bordered column={3} className="mb-4">
            <Descriptions.Item label={tr('Customer', '客户')} span={2}>
              {bill.customer ? (
                <>
                  <span className="v4-mono text-v4-muted">{bill.customer.code}</span> ·{' '}
                  <span className="font-medium text-v4-heading">{bill.customer.name}</span>
                </>
              ) : (
                <span className="v4-mono">{bill.customerId}</span>
              )}
            </Descriptions.Item>
            <Descriptions.Item label={tr('Period', '账期')}>
              <span className="v4-mono">{bill.period}</span>
            </Descriptions.Item>
            <Descriptions.Item label={tr('Bill No.', '账单号')}>
              <span className="v4-mono">{bill.billNo}</span>
            </Descriptions.Item>
            <Descriptions.Item label={tr('Status', '状态')}>
              <div className="flex flex-wrap items-center gap-1.5">
                <V4StatusPill label={statusLabel(bill.status)} tone={STATUS_TONE[bill.status] ?? 'neutral'} />
                {bill.isProvisional && <V4StatusPill label={tr('Provisional', '待确认')} tone="amber" />}
              </div>
            </Descriptions.Item>
            <Descriptions.Item label={tr('Tax Reg. No.', '税号')}>
              {bill.taxRegistrationNo ? <span className="v4-mono">{bill.taxRegistrationNo}</span> : '—'}
            </Descriptions.Item>
            <Descriptions.Item label={tr('Due Date', '到期')}>
              <span className="v4-mono">{fmtDay(bill.dueDate)}</span>
            </Descriptions.Item>
            <Descriptions.Item label={tr('Paid At', '已付时间')}>
              <span className="v4-mono">{fmtTime(bill.paidAt)}</span>
            </Descriptions.Item>
            <Descriptions.Item label={tr('Finalized At', '确认时间')}>
              <span className="v4-mono">{fmtTime(bill.finalizedAt)}</span>
            </Descriptions.Item>
            <Descriptions.Item label={tr('Paid / Remaining', '已付 / 待付尾款')}>
              <span className="v4-mono">
                {fmtMoney(bill.paidAmount)} / {fmtMoney(remainingAmount(bill))}
              </span>
            </Descriptions.Item>
            <Descriptions.Item label={tr('Source Events', '事件数')} span={2}>
              {bill.sourceEvents ? (
                <span className="v4-mono">
                  {tr('Outbound', '出库')} {bill.sourceEvents.outboundOrders} · {tr('Inbound', '入库')}{' '}
                  {bill.sourceEvents.receivingOrders}
                </span>
              ) : (
                '—'
              )}
            </Descriptions.Item>
          </Descriptions>

          {warnings.length > 0 && (
            <Alert
              type="warning"
              showIcon
              className="mb-4"
              message={tr(`Notices (${warnings.length})`, `提示（${warnings.length}）`)}
              description={
                <ul className="m-0 pl-4" data-testid="bill-warnings">
                  {warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              }
            />
          )}

          {groups.length === 0 ? (
            <Empty description={tr('No billing line items in this period', '本期没有计费明细')} />
          ) : (
            groups.map((g) => (
              <div key={g.kind} className="mb-4" data-testid={`bill-group-${g.kind}`}>
                <Divider orientation="left" orientationMargin={0} style={{ marginTop: 8 }}>
                  <Space size={8}>
                    <span className="font-semibold text-v4-heading">{kindLabel(g.kind)}</span>
                    <span className="text-[12px] font-normal text-v4-muted">
                      {tr(`${g.rows.length} items`, `${g.rows.length} 项`)}
                    </span>
                  </Space>
                </Divider>
                <Table
                  dataSource={g.rows}
                  columns={lineColumns}
                  rowKey={(r, i) => `${r.id}-${r.feeType}-${i ?? 0}`}
                  size="small"
                  pagination={false}
                  summary={() => (
                    <Table.Summary.Row>
                      <Table.Summary.Cell index={0} colSpan={4}>
                        <span className="text-[12px] text-v4-muted">
                          {tr('Subtotal', '小计')} · {kindLabel(g.kind)}
                        </span>
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={1} align="right">
                        <span className="v4-mono font-bold text-v4-heading">{fmtMoney(g.subtotal)}</span>
                      </Table.Summary.Cell>
                    </Table.Summary.Row>
                  )}
                />
              </div>
            ))
          )}

          <div className="flex items-baseline justify-between rounded-[16px] border border-v4-border bg-v4-elevated px-5 py-3.5">
            <div>
              <div className="text-[14px] font-bold text-v4-heading">{tr('Bill Total', '账单合计')}</div>
              <div className="text-[11.5px] text-v4-muted">
                {tr('Currency per rate card', '币种以价卡为准')}
              </div>
            </div>
            <span
              className="v4-mono text-[22px] font-bold text-v4-primary"
              data-testid="bill-total"
            >
              {fmtMoney(bill.amount)}
            </span>
          </div>

          {totalMismatch && (
            <Alert
              type="error"
              showIcon
              className="mt-3"
              message={tr('Line total does not match bill amount', '明细合计与账单金额不一致')}
              description={tr(
                `Lines total ${fmtMoney(linesTotal)} vs bill amount ${fmtMoney(bill.amount)}. Do not invoice — contact an administrator.`,
                `明细合计 ${fmtMoney(linesTotal)}，账单金额 ${fmtMoney(bill.amount)}。请勿据此开票，联系管理员核查。`,
              )}
            />
          )}
        </>
      )}

      <Modal
        open={finalizeOpen}
        title={tr(`Finalize / Adjust · ${bill?.billNo ?? ''}`, `补录 / 确认 · ${bill?.billNo ?? ''}`)}
        onCancel={() => setFinalizeOpen(false)}
        destroyOnHidden
        footer={[
          <Button key="cancel" onClick={() => setFinalizeOpen(false)}>
            {tr('Cancel', '取消')}
          </Button>,
          <Button key="ok" type="primary" loading={finalizing} onClick={submitFinalize}>
            {tr('Submit Finalization', '提交确认')}
          </Button>,
        ]}
      >
        <Alert
          type="info"
          showIcon
          className="mb-4"
          message={tr('Tax will be recalculated with delta posted', '确认后将重算税费并只记差额')}
          description={tr(
            'Enter the monthly total carrier-invoiced amount for each pass-through surcharge; the system allocates it proportionally across eligible outbound orders by base freight and recalculates destination tax.',
            '实报实销项按「本月承运商账单实报总额」填写，系统将按各出库单基础运费占比自动分摊至对应订单并重算目的地税费（不重复累加）；确认项勾选即表示已人工复核。提交后账单不再是待确认状态。',
          )}
        />
        <Form form={finalizeForm} layout="vertical" name="finalize">
          {pendingSurcharges.length > 0 && (
            <>
              <div className="text-[13px] font-semibold text-v4-heading">
                {tr('Pending Pass-through Surcharges', '待录入的实报实销项')}
              </div>
              <Table
                className="mt-2 mb-4"
                dataSource={pendingSurcharges}
                rowKey={(r, i) => `${r.id}-${r.feeType}-${i ?? 0}`}
                size="small"
                pagination={false}
                columns={[
                  {
                    title: tr('Code', '编码'),
                    dataIndex: 'feeType',
                    width: 100,
                    render: (v: string) => <span className="v4-mono">{v}</span>,
                  },
                  { title: tr('Description', '说明'), dataIndex: 'description', ellipsis: true },
                  {
                    title: tr('Orders', '笔数'),
                    dataIndex: 'qty',
                    width: 65,
                    align: 'right' as const,
                    render: (v: number | string) => <span className="v4-mono">{toNum(v)}</span>,
                  },
                  {
                    title: tr('Monthly Actual Total', '本月实报总额'),
                    width: 155,
                    render: (_: unknown, r: BillItem) => (
                      <Form.Item
                        name={`actual_${r.id}`}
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
                    title: tr('Avg / Order', '折合单均'),
                    width: 110,
                    align: 'right' as const,
                    render: (_: unknown, r: BillItem) => (
                      <Form.Item noStyle shouldUpdate>
                        {() => {
                          const totalActual = toNum(finalizeForm.getFieldValue(`actual_${r.id}`));
                          const q = toNum(r.qty);
                          return <span className="v4-mono font-bold">{fmtMoney(q > 0 ? totalActual / q : 0)}</span>;
                        }}
                      </Form.Item>
                    ),
                  },
                ]}
              />
            </>
          )}
          {applicableConfirmations.length > 0 && (
            <>
              <div className="text-[13px] font-semibold text-v4-heading">
                {tr('Manual Confirmations Required', '需人工确认')}
              </div>
              <div className="mt-2">
                {applicableConfirmations.map((t) => (
                  <Form.Item
                    key={t.code}
                    name={`confirm_${t.code}`}
                    valuePropName="checked"
                    style={{ marginBottom: 8 }}
                  >
                    <Checkbox>{tr(t.en, t.zh)}</Checkbox>
                  </Form.Item>
                ))}
              </div>
            </>
          )}
          {pendingSurcharges.length === 0 && applicableConfirmations.length === 0 && (
            <Empty description={tr('No pending items or confirmations', '没有待录入或待确认的项目')} />
          )}
        </Form>
      </Modal>

      <Modal
        open={payConfirmOpen}
        title={tr(`Mark bill ${bill?.billNo ?? ''} as paid?`, `标记账单 ${bill?.billNo ?? ''} 为已付？`)}
        onCancel={() => setPayConfirmOpen(false)}
        okText={tr('Confirm Payment', '确认收款')}
        cancelText={tr('Cancel', '取消')}
        confirmLoading={paying}
        onOk={doMarkPaid}
        destroyOnHidden
      >
        {bill?.status === 'partially_paid'
          ? tr(
              `This bill has ${fmtMoney(bill.paidAmount)} paid. Confirming will collect the remaining ${fmtMoney(remainingAmount(bill))}, update customer balance, and mark as Paid.`,
              `该账单已付 ${fmtMoney(bill.paidAmount)}，本次将补收尾款 ${fmtMoney(remainingAmount(bill))} 并更新客户余额，标记为已结清。`,
            )
          : bill?.isProvisional
            ? tr(
                `This bill still has provisional items. Confirm payment for current amount ${fmtMoney(bill.amount)}?`,
                `该账单仍有待确认项，确认按当前金额 ${fmtMoney(bill.amount)} 记收款？`,
              )
            : tr(
                `This will record a payment of ${fmtMoney(bill?.amount)} and update the customer balance.`,
                `将记录一笔 ${fmtMoney(bill?.amount)} 的收款并更新客户余额。`,
              )}
      </Modal>
    </Drawer>
  );
};

export default BillDetailDrawer;
