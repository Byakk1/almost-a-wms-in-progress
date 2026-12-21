import React, { useCallback, useEffect, useState } from 'react';
import { Button, Descriptions, Drawer, Form, Input, InputNumber, Modal, Select, Space, Tag } from 'antd';
import { useSearchParams } from 'react-router-dom';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useCan } from '../../../router/permissions';
import { useI18n } from '../../../i18n';
import {
  EvidenceUploader,
  V4Card,
  V4DataTable,
  V4FilterBar,
  V4KpiCard,
  V4PageHeader,
  V4StatusPill,
  IconAlert,
  IconInbound,
  type V4Column,
  type V4Tone,
} from '../../../components/v4';

interface DiscrepancyRow {
  id: string;
  discrepancyNo: string;
  receivingOrderId: string;
  warehouseId: string;
  customerId: string;
  productId?: string | null;
  type: 'SHORTAGE' | 'OVERAGE' | 'DAMAGED' | 'UNEXPECTED_SKU' | 'LABEL_MISMATCH' | 'EXPIRED';
  expectedQty: number;
  actualQty: number;
  affectedQty: number;
  status: 'OPEN' | 'WAITING_CUSTOMER' | 'APPROVED' | 'REJECTED' | 'RESOLVED' | 'CLOSED';
  customerDecision?: string | null;
  billableFee?: number | null;
  manualChargeId?: string | null;
  resolutionNote?: string | null;
  createdAt: string;
  receivingOrder?: { id: string; receivingNo: string; status: string; containerNo?: string | null };
  customer?: { id: string; code: string; name: string; billingCurrency?: string };
  warehouse?: { id: string; code: string; name: string };
  product?: { id: string; sku: string; name: string } | null;
}

const TYPE_META: Record<string, { en: string; zh: string; color: string }> = {
  SHORTAGE: { en: 'Shortage', zh: '少收', color: 'volcano' },
  OVERAGE: { en: 'Overage', zh: '超收', color: 'orange' },
  DAMAGED: { en: 'Damaged', zh: '到仓破损', color: 'red' },
  UNEXPECTED_SKU: { en: 'Unexpected SKU', zh: '未预报商品', color: 'purple' },
  LABEL_MISMATCH: { en: 'Label Mismatch', zh: '条码不符', color: 'gold' },
  EXPIRED: { en: 'Expired / Short Shelf', zh: '临期/过期', color: 'magenta' },
};

const STATUS_META: Record<string, { en: string; zh: string; tone: V4Tone }> = {
  OPEN: { en: 'Open', zh: '待处理', tone: 'red' },
  WAITING_CUSTOMER: { en: 'Waiting Customer', zh: '待货主确认', tone: 'amber' },
  APPROVED: { en: 'Customer Confirmed', zh: '货主已确认', tone: 'primary' },
  REJECTED: { en: 'On Hold', zh: '货主挂起', tone: 'neutral' },
  RESOLVED: { en: 'Resolved', zh: '已执行处置', tone: 'green' },
  CLOSED: { en: 'Closed', zh: '已关闭', tone: 'neutral' },
};

const DECISION_OPTIONS = [
  { value: 'ACCEPT_TO_STOCK', en: 'Accept to Stock', zh: '转良品入库' },
  { value: 'SCRAP', en: 'Scrap / Dispose', zh: '销毁处理' },
  { value: 'RETURN_TO_SUPPLIER', en: 'Return to Supplier', zh: '退回供应商' },
  { value: 'CLAIM_CARRIER', en: 'Claim Carrier', zh: '头程索赔' },
  { value: 'HOLD', en: 'Keep on Hold', zh: '继续暂存挂起' },
];

const fmtAgeHours = (createdAt: string) => {
  const diffMs = Date.now() - new Date(createdAt).getTime();
  const hrs = Math.max(0, Math.floor(diffMs / 3_600_000));
  return hrs >= 24 ? `${Math.floor(hrs / 24)}d ${hrs % 24}h` : `${hrs}h`;
};

const ReceivingDiscrepanciesPage: React.FC = () => {
  const { tr } = useI18n();
  const canResolve = useCan('discrepancy.resolve');
  const [searchParams, setSearchParams] = useSearchParams();
  const initialOrderId = searchParams.get('receivingOrderId') || '';

  const [rows, setRows] = useState<DiscrepancyRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [receivingOrderIdFilter, setReceivingOrderIdFilter] = useState(initialOrderId);

  const [selected, setSelected] = useState<DiscrepancyRow | null>(null);
  const [reqModalOpen, setReqModalOpen] = useState(false);
  const [resolveModalOpen, setResolveModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [reqForm] = Form.useForm();
  const [resolveForm] = Form.useForm();

  const fetchRows = useCallback(
    async (nextPage = page, nextPageSize = pageSize) => {
      setLoading(true);
      try {
        const res: any = await request.get('/receiving-discrepancies', {
          params: {
            page: nextPage,
            pageSize: nextPageSize,
            status: statusFilter || undefined,
            type: typeFilter || undefined,
            receivingOrderId: receivingOrderIdFilter || undefined,
          },
        });
        const list: DiscrepancyRow[] = Array.isArray(res?.data) ? res.data : [];
        setRows(list);
        setTotal(res?.pagination?.total ?? list.length);
      } catch {
        setRows([]);
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, statusFilter, typeFilter, receivingOrderIdFilter],
  );

  useEffect(() => {
    void fetchRows(page, pageSize);
  }, [fetchRows, page, pageSize]);

  const openDrawer = async (row: DiscrepancyRow) => {
    setSelected(row);
    try {
      const res: any = await request.get(`/receiving-discrepancies/${row.id}`);
      if (res?.data) setSelected(res.data);
    } catch {
      // keep row snapshot
    }
  };

  const handleRequestCustomer = async () => {
    if (!selected) return;
    const vals = await reqForm.validateFields();
    setSubmitting(true);
    try {
      const res: any = await request.post(`/receiving-discrepancies/${selected.id}/request-customer`, vals);
      message.success(tr('Sent to customer portal for decision', '已推送至客户门户待货主确认'));
      setReqModalOpen(false);
      reqForm.resetFields();
      if (res?.data) setSelected(res.data);
      await fetchRows();
    } finally {
      setSubmitting(false);
    }
  };

  const handleResolve = async () => {
    if (!selected) return;
    const vals = await resolveForm.validateFields();
    setSubmitting(true);
    try {
      const res: any = await request.post(`/receiving-discrepancies/${selected.id}/resolve`, vals);
      message.success(
        tr('Discrepancy resolved & inventory/billing synced', '差异处置已执行，库存与计费已同步闭环'),
      );
      setResolveModalOpen(false);
      resolveForm.resetFields();
      if (res?.data) setSelected(res.data);
      await fetchRows();
    } finally {
      setSubmitting(false);
    }
  };

  const openCount = rows.filter((r) => r.status === 'OPEN').length;
  const waitingCount = rows.filter((r) => r.status === 'WAITING_CUSTOMER').length;
  const approvedCount = rows.filter((r) => r.status === 'APPROVED').length;

  const columns: V4Column<DiscrepancyRow>[] = [
    {
      key: 'discrepancyNo',
      title: tr('Discrepancy No', '差异单号'),
      width: 165,
      mono: true,
      render: (r) => (
        <button
          type="button"
          onClick={() => openDrawer(r)}
          className="border-0 bg-transparent p-0 v4-mono font-semibold text-v4-heading hover:text-v4-primary cursor-pointer"
        >
          {r.discrepancyNo}
        </button>
      ),
    },
    {
      key: 'receivingNo',
      title: tr('Receiving No', '来源收货单'),
      width: 155,
      mono: true,
      render: (r) => <span className="v4-mono text-v4-ink">{r.receivingOrder?.receivingNo || '—'}</span>,
    },
    {
      key: 'customer',
      title: tr('Customer', '货主'),
      render: (r) => <span className="font-medium text-v4-ink">{r.customer?.name || '—'}</span>,
    },
    {
      key: 'sku',
      title: 'SKU',
      width: 150,
      mono: true,
      render: (r) => <span className="v4-mono">{r.product?.sku || '—'}</span>,
    },
    {
      key: 'type',
      title: tr('Type', '差异类型'),
      width: 130,
      render: (r) => {
        const meta = TYPE_META[r.type] ?? { en: r.type, zh: r.type, color: 'default' };
        return <Tag color={meta.color}>{tr(meta.en, meta.zh)}</Tag>;
      },
    },
    {
      key: 'qty',
      title: tr('Exp / Act / Affected', '预期 / 实收 / 差异'),
      width: 150,
      align: 'right',
      mono: true,
      render: (r) => (
        <span className="v4-mono text-[12px]">
          {r.expectedQty} / {r.actualQty} / <strong className="text-v4-red">{r.affectedQty}</strong>
        </span>
      ),
    },
    {
      key: 'decision',
      title: tr('Decision', '处置方案'),
      width: 150,
      render: (r) =>
        r.customerDecision ? (
          <Tag color="blue" className="v4-mono">
            {r.customerDecision}
          </Tag>
        ) : (
          <span className="text-[12px] text-v4-muted">—</span>
        ),
    },
    {
      key: 'fee',
      title: tr('Fee', '处置费'),
      width: 95,
      align: 'right',
      mono: true,
      render: (r) =>
        r.billableFee != null && r.billableFee > 0 ? (
          <span className="v4-mono font-semibold text-v4-heading">
            {Number(r.billableFee).toFixed(2)}
          </span>
        ) : (
          <span className="text-v4-muted">—</span>
        ),
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      width: 130,
      render: (r) => {
        const meta = STATUS_META[r.status] ?? { en: r.status, zh: r.status, tone: 'neutral' as V4Tone };
        return <V4StatusPill label={tr(meta.en, meta.zh)} tone={meta.tone} />;
      },
    },
    {
      key: 'age',
      title: tr('SLA Age', '挂起时长'),
      width: 90,
      mono: true,
      render: (r) => <span className="v4-mono text-[12px] text-v4-muted">{fmtAgeHours(r.createdAt)}</span>,
    },
    {
      key: 'ops',
      title: tr('Action', '操作'),
      width: 110,
      render: (r) => (
        <button
          type="button"
          onClick={() => openDrawer(r)}
          className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-primary hover:underline cursor-pointer"
        >
          {tr('Inspect & Act', '查看/处置')}
        </button>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      <V4PageHeader
        title={tr('Receiving Discrepancies', '入库差异工单中心')}
        subtitle={tr(
          'Line-level shortage, overage, damaged, unplanned SKU, and expiry disputes with evidence & billing closeout',
          '按明细行追踪少收、超收、到仓破损、未预报商品及临期隔离差异，支持现场留证、货主确认与库存/计费闭环',
        )}
        badge={<V4StatusPill label={`${total} ${tr('cases', '单')}`} tone="red" showDot={false} />}
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <V4KpiCard icon={<IconInbound size={22} />} value={total} label={tr('Total Discrepancies', '筛选差异总数')} tone="primary" />
        <V4KpiCard icon={<IconAlert size={22} />} value={openCount} label={tr('Open (Page)', '本页待处理')} tone={openCount > 0 ? 'red' : 'green'} />
        <V4KpiCard icon={<IconAlert size={22} />} value={waitingCount} label={tr('Waiting Customer (Page)', '本页待货主确认')} tone="amber" />
        <V4KpiCard icon={<IconInbound size={22} />} value={approvedCount} label={tr('Ready to Execute (Page)', '货主已确认待执行')} tone="chart2" />
      </div>

      <V4Card title={tr('Discrepancy Queue', '差异工单列表')}>
        <V4FilterBar
          className="mb-4"
          loading={loading}
          onRefresh={() => fetchRows()}
          onReset={() => {
            setStatusFilter('');
            setTypeFilter('');
            setReceivingOrderIdFilter('');
            setSearchParams({});
            setPage(1);
          }}
          filters={
            <>
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select"
              >
                <option value="">{tr('All Statuses', '全部状态')}</option>
                {Object.entries(STATUS_META).map(([k, v]) => (
                  <option key={k} value={k}>
                    {tr(v.en, v.zh)}
                  </option>
                ))}
              </select>
              <select
                value={typeFilter}
                onChange={(e) => {
                  setTypeFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select"
              >
                <option value="">{tr('All Types', '全部差异类型')}</option>
                {Object.entries(TYPE_META).map(([k, v]) => (
                  <option key={k} value={k}>
                    {tr(v.en, v.zh)}
                  </option>
                ))}
              </select>
            </>
          }
        />

        <V4DataTable<DiscrepancyRow>
          columns={columns}
          dataSource={rows}
          rowKey="id"
          loading={loading}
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

      <Drawer
        title={selected ? `${tr('Discrepancy', '差异工单')} · ${selected.discrepancyNo}` : tr('Discrepancy Details', '差异详情')}
        width="min(680px, 100vw)"
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        extra={
          selected && canResolve && (
            <Space>
              {selected.status === 'OPEN' && (
                <Button
                  onClick={() => {
                    reqForm.setFieldsValue({ billableFee: selected.billableFee ?? undefined, note: '' });
                    setReqModalOpen(true);
                  }}
                >
                  {tr('Request Customer Decision', '推送货主确认')}
                </Button>
              )}
              {['OPEN', 'APPROVED', 'REJECTED'].includes(selected.status) && (
                <Button
                  type="primary"
                  onClick={() => {
                    resolveForm.setFieldsValue({
                      decision: selected.customerDecision || undefined,
                      billableFee: selected.billableFee ?? 0,
                      resolutionNote: selected.resolutionNote || '',
                    });
                    setResolveModalOpen(true);
                  }}
                >
                  {tr('Resolve & Sync Stock/Fee', '执行处置并闭环')}
                </Button>
              )}
            </Space>
          )
        }
      >
        {selected && (
          <div className="flex flex-col gap-5">
            <Descriptions size="small" column={2} bordered>
              <Descriptions.Item label={tr('Discrepancy No', '差异单号')}>
                <span className="v4-mono font-semibold">{selected.discrepancyNo}</span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Status', '状态')}>
                <V4StatusPill
                  label={tr(STATUS_META[selected.status]?.en ?? selected.status, STATUS_META[selected.status]?.zh ?? selected.status)}
                  tone={STATUS_META[selected.status]?.tone ?? 'neutral'}
                />
              </Descriptions.Item>
              <Descriptions.Item label={tr('Receiving Order', '来源收货单')}>
                <span className="v4-mono">{selected.receivingOrder?.receivingNo || '—'}</span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Customer', '货主')}>
                {selected.customer?.name || '—'}
              </Descriptions.Item>
              <Descriptions.Item label="SKU">
                <span className="v4-mono font-semibold">{selected.product?.sku || '—'}</span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Type', '差异类型')}>
                <Tag color={TYPE_META[selected.type]?.color}>
                  {tr(TYPE_META[selected.type]?.en ?? selected.type, TYPE_META[selected.type]?.zh ?? selected.type)}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Expected / Actual', '预期 / 实收')}>
                <span className="v4-mono">{selected.expectedQty} / {selected.actualQty}</span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Affected Qty', '差异数量')}>
                <span className="v4-mono font-bold text-v4-red">{selected.affectedQty}</span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Decision', '处置决策')}>
                {selected.customerDecision || '—'}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Billable Fee', '处置计费')}>
                {selected.billableFee != null ? `${Number(selected.billableFee).toFixed(2)} ${selected.customer?.billingCurrency || 'CAD'}` : '—'}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Resolution Note', '处置备注')} span={2}>
                {selected.resolutionNote || '—'}
              </Descriptions.Item>
            </Descriptions>

            <V4Card>
              <EvidenceUploader
                warehouseId={selected.warehouseId}
                customerId={selected.customerId}
                entityType="RECEIVING_DISCREPANCY"
                entityId={selected.id}
              />
            </V4Card>
          </div>
        )}
      </Drawer>

      <Modal
        title={tr('Request Customer Confirmation', '推送货主确认处置')}
        open={reqModalOpen}
        confirmLoading={submitting}
        onCancel={() => setReqModalOpen(false)}
        onOk={handleRequestCustomer}
      >
        <Form form={reqForm} layout="vertical">
          <Form.Item name="billableFee" label={tr('Estimated Handling / Disposal Fee (optional)', '预估处置费（选填）')}>
            <InputNumber min={0} precision={2} className="w-full" />
          </Form.Item>
          <Form.Item name="note" label={tr('Message to Shipper', '给货主的说明')}>
            <Input.TextArea rows={3} placeholder={tr('Describe the physical damage or unplanned SKU details', '说明到仓破损或未预报商品详情，请货主选择入库/销毁/退运')} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={tr('Resolve Discrepancy & Execute Stock/Fee', '执行差异处置（同步库存与计费）')}
        open={resolveModalOpen}
        confirmLoading={submitting}
        onCancel={() => setResolveModalOpen(false)}
        onOk={handleResolve}
      >
        <Form form={resolveForm} layout="vertical">
          <Form.Item
            name="decision"
            label={tr('Final Disposition', '最终处置方案')}
            rules={[{ required: true, message: tr('Select disposition', '请选择处置方案') }]}
          >
            <Select options={DECISION_OPTIONS.map((o) => ({ value: o.value, label: tr(o.en, o.zh) }))} />
          </Form.Item>
          <Form.Item
            name="billableFee"
            label={tr('Billable Fee (creates PENDING ManualCharge if > 0)', '实收处置费（大于 0 自动生成待出账杂费单）')}
          >
            <InputNumber min={0} precision={2} className="w-full" />
          </Form.Item>
          <Form.Item name="resolutionNote" label={tr('Resolution Note', '处置说明')}>
            <Input.TextArea rows={3} placeholder={tr('Record operator handling notes', '记录实际库存流转/销毁/索赔说明')} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default ReceivingDiscrepanciesPage;
