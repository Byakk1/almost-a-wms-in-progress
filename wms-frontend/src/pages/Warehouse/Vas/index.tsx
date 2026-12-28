import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
} from 'antd';
import { MinusCircleOutlined, PlusOutlined } from '@ant-design/icons';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { formatCustomerLabel } from '../../../utils/customerLabel';
import {
  IconAlert,
  IconFinance,
  IconPlus,
  IconRefresh,
  IconWarehouse,
  V4Card,
  V4DataTable,
  V4KpiCard,
  V4PageHeader,
  V4StatusPill,
  type V4Column,
  type V4RowActionItem,
  type V4Tone,
} from '../../../components/v4';

const VAS_TYPE_OPTIONS = [
  { value: 'FNSKU_RELABEL', en: 'FNSKU Relabel', zh: 'FNSKU 换标' },
  { value: 'RMA_REFURBISH', en: 'RMA Refurbish', zh: '退件翻新质检' },
  { value: 'KITTING', en: 'Kitting (Bundle)', zh: '组合装打包 (Kitting)' },
  { value: 'DEKITTING', en: 'Dekitting (Split)', zh: '组合拆包 (Dekitting)' },
  { value: 'CARTON_RELABEL', en: 'Carton Relabel', zh: '换箱唛贴标' },
  { value: 'PHOTO_INSPECT', en: 'Photo Inspection', zh: '拍照清点检验' },
];

const STATUS_META: Record<string, { en: string; zh: string; tone: V4Tone }> = {
  DRAFT: { en: 'Draft', zh: '草稿', tone: 'neutral' },
  QUOTED_PENDING_CONFIRM: { en: 'Quoted (Pending Client)', zh: '待货主确认报价', tone: 'amber' },
  MATERIAL_FROZEN: { en: 'Materials Frozen', zh: '已锁库待作业', tone: 'primary' },
  IN_PROGRESS: { en: 'In Progress', zh: '车间作业中', tone: 'chart2' },
  QC_REVIEW: { en: 'QC Review', zh: '待质检复核', tone: 'amber' },
  COMPLETED: { en: 'Completed & Billed', zh: '已完工入账', tone: 'green' },
  CANCELLED: { en: 'Cancelled', zh: '已取消', tone: 'red' },
};

const VasWorkOrdersPage: React.FC = () => {
  const { tr } = useI18n();
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string | undefined>(undefined);
  const [typeFilter, setTypeFilter] = useState<string | undefined>(undefined);
  const [keyword, setKeyword] = useState('');

  // Reference master data for creation modal
  const [customers, setCustomers] = useState<any[]>([]);
  const [warehouses, setWarehouses] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [locations, setLocations] = useState<any[]>([]);

  // Modals & Drawers
  const [createOpen, setCreateOpen] = useState(false);
  const [quoteTarget, setQuoteTarget] = useState<any | null>(null);
  const [qcTarget, setQcTarget] = useState<any | null>(null);
  const [rejectTarget, setRejectTarget] = useState<any | null>(null);
  const [feeTarget, setFeeTarget] = useState<any | null>(null);
  const [detailOrder, setDetailOrder] = useState<any | null>(null);
  const [saving, setSaving] = useState(false);

  const [createForm] = Form.useForm();
  const [quoteForm] = Form.useForm();
  const [qcForm] = Form.useForm();
  const [rejectForm] = Form.useForm();
  const [feeForm] = Form.useForm();
  const selectedCreateCustomerId = Form.useWatch('customerId', createForm);
  const selectedCreateWarehouseId = Form.useWatch('warehouseId', createForm);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const res: any = await request.get('/vas-orders', {
        params: {
          pageSize: 100,
          status: statusFilter || undefined,
          vasType: typeFilter || undefined,
          q: keyword.trim() || undefined,
        },
      });
      setRows(Array.isArray(res?.data) ? res.data : []);
    } catch {
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, typeFilter, keyword]);

  const loadRefs = useCallback(async () => {
    try {
      const [cRes, wRes, pRes, lRes]: any[] = await Promise.all([
        request.get('/customers', { params: { pageSize: 200 } }).catch(() => ({ data: [] })),
        request.get('/warehouses').catch(() => ({ data: [] })),
        request.get('/products', { params: { pageSize: 500 } }).catch(() => ({ data: [] })),
        request.get('/locations', { params: { pageSize: 500 } }).catch(() => ({ data: [] })),
      ]);
      setCustomers(Array.isArray(cRes?.data) ? cRes.data : []);
      setWarehouses(Array.isArray(wRes?.data) ? wRes.data : []);
      setProducts(Array.isArray(pRes?.data) ? pRes.data : []);
      setLocations(Array.isArray(lRes?.data) ? lRes.data : []);
    } catch {
      // handled by interceptor
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    void loadRefs();
  }, [loadRefs]);

  const kpis = useMemo(() => {
    const active = rows.filter((r) => ['MATERIAL_FROZEN', 'IN_PROGRESS'].includes(r.status)).length;
    const qc = rows.filter((r) => r.status === 'QC_REVIEW').length;
    const pendingQuote = rows.filter((r) => r.status === 'QUOTED_PENDING_CONFIRM').length;
    const revenue = rows
      .filter((r) => r.status === 'COMPLETED')
      .reduce((s, r) => s + Number(r.actualFeeAmount ?? 0), 0);
    return { active, qc, pendingQuote, revenue };
  }, [rows]);

  const refreshDetailIfOpen = async (id: string) => {
    if (detailOrder?.id === id) {
      const res: any = await request.get(`/vas-orders/${id}`).catch(() => null);
      if (res?.data) setDetailOrder(res.data);
    }
  };

  const handleCreate = async () => {
    const vals = await createForm.validateFields();
    setSaving(true);
    try {
      await request.post('/vas-orders', vals);
      message.success(tr('VAS Work Order created', 'VAS 增值工单已创建'));
      setCreateOpen(false);
      createForm.resetFields();
      await loadList();
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitQuote = async () => {
    if (!quoteTarget) return;
    const vals = await quoteForm.validateFields();
    setSaving(true);
    try {
      await request.post(`/vas-orders/${quoteTarget.id}/quote`, vals);
      message.success(tr('Quote sent to customer for approval', '报价已发送，待货主在门户确认'));
      setQuoteTarget(null);
      await loadList();
      await refreshDetailIfOpen(quoteTarget.id);
    } finally {
      setSaving(false);
    }
  };

  const handleFreeze = async (r: any) => {
    await request.post(`/vas-orders/${r.id}/freeze`);
    message.success(tr(`Materials frozen for ${r.vasNo}`, `工单 ${r.vasNo} 源库存已锁库`));
    await loadList();
    await refreshDetailIfOpen(r.id);
  };

  const handleStart = async (r: any) => {
    await request.post(`/vas-orders/${r.id}/start`);
    message.success(tr(`Workshop started ${r.vasNo}`, `工单 ${r.vasNo} 已领单开工`));
    await loadList();
    await refreshDetailIfOpen(r.id);
  };

  const handleSubmitQc = async () => {
    if (!qcTarget) return;
    const vals = await qcForm.validateFields();
    setSaving(true);
    try {
      const photos = String(vals.evidencePhotosText ?? '')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      await request.post(`/vas-orders/${qcTarget.id}/submit-qc`, {
        laborMinutes: Number(vals.laborMinutes ?? 0),
        evidencePhotos: photos,
        remark: vals.remark,
      });
      message.success(tr('Submitted to QC Review', '已完工提报质检复核'));
      setQcTarget(null);
      await loadList();
      await refreshDetailIfOpen(qcTarget.id);
    } finally {
      setSaving(false);
    }
  };

  const handleApproveQc = async (r: any) => {
    await request.post(`/vas-orders/${r.id}/qc-approve`);
    message.success(
      tr(
        `${r.vasNo} QC approved — inventory atomically converted & fee posted to billing`,
        `工单 ${r.vasNo} 质检通过：库存已原子转换（继承原库龄）并自动入账月结计费！`,
      ),
    );
    await loadList();
    await refreshDetailIfOpen(r.id);
  };

  const handleRejectQc = async () => {
    if (!rejectTarget) return;
    const vals = await rejectForm.validateFields();
    setSaving(true);
    try {
      await request.post(`/vas-orders/${rejectTarget.id}/qc-reject`, vals);
      message.warning(tr('Returned to workshop for rework', '已驳回车间返工'));
      setRejectTarget(null);
      await loadList();
      await refreshDetailIfOpen(rejectTarget.id);
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = async (r: any) => {
    await request.post(`/vas-orders/${r.id}/cancel`, { reason: 'Cancelled from VAS Console' });
    message.success(tr(`Cancelled ${r.vasNo} and unfroze locked materials`, `已取消 ${r.vasNo} 并解冻锁库库存`));
    await loadList();
    await refreshDetailIfOpen(r.id);
  };

  const handleAddFee = async () => {
    if (!feeTarget) return;
    const vals = await feeForm.validateFields();
    setSaving(true);
    try {
      await request.post(`/vas-orders/${feeTarget.id}/fees`, vals);
      message.success(tr('Fee item added', '已追加增值费用项'));
      setFeeTarget(null);
      await loadList();
      await refreshDetailIfOpen(feeTarget.id);
    } finally {
      setSaving(false);
    }
  };

  const typeLabel = (code: string) => {
    const found = VAS_TYPE_OPTIONS.find((x) => x.value === code);
    return found ? tr(found.en, found.zh) : code;
  };

  const columns: V4Column<any>[] = [
    {
      key: 'vasNo',
      title: tr('VAS No.', '工单号'),
      width: 165,
      render: (r) => (
        <button
          type="button"
          className="v4-mono font-bold text-v4-primary hover:underline"
          onClick={() => setDetailOrder(r)}
        >
          {r.vasNo}
        </button>
      ),
    },
    {
      key: 'vasType',
      title: tr('Service Type', '服务类型'),
      width: 155,
      render: (r) => <Tag color="purple">{typeLabel(r.vasType)}</Tag>,
    },
    {
      key: 'customer',
      title: tr('Customer', '货主'),
      width: 155,
      render: (r) => `${r.customer?.code ?? ''} ${r.customer?.name ?? ''}`,
    },
    {
      key: 'warehouse',
      title: tr('Warehouse', '仓库'),
      width: 110,
      mono: true,
      render: (r) => r.warehouse?.code ?? '—',
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      width: 155,
      render: (r) => {
        const m = STATUS_META[r.status] ?? { en: r.status, zh: r.status, tone: 'neutral' as V4Tone };
        return <V4StatusPill label={tr(m.en, m.zh)} tone={m.tone} />;
      },
    },
    {
      key: 'lines',
      title: tr('Conversion Summary', '源 → 目标转换'),
      render: (r) => {
        const src = (r.lines ?? []).filter((l: any) => l.direction === 'CONSUME_SOURCE');
        const dst = (r.lines ?? []).filter((l: any) => l.direction === 'PRODUCE_TARGET');
        return (
          <div className="text-[12px]">
            <span className="text-v4-muted">
              {src.map((l: any) => `${l.product?.sku ?? ''}×${l.plannedQty}[${l.fromInventoryStatus}]`).join(', ') || '—'}
            </span>
            {dst.length > 0 && (
              <>
                <span className="mx-1.5 font-bold text-v4-primary">→</span>
                <span className="font-semibold">
                  {dst.map((l: any) => `${l.product?.sku ?? ''}×${l.plannedQty}`).join(', ')}
                </span>
              </>
            )}
          </div>
        );
      },
    },
    {
      key: 'fee',
      title: tr('Fee / Labor', '实收费用 / 工时'),
      width: 155,
      mono: true,
      render: (r) => (
        <div>
          <div className="font-semibold">
            {Number(r.actualFeeAmount ?? 0).toFixed(2)} {r.currency}
          </div>
          <div className="text-[11px] text-v4-muted">{r.laborMinutes ?? 0} min</div>
        </div>
      ),
    },
  ];

  const getRowActions = (r: any): V4RowActionItem[] => {
    const actions: V4RowActionItem[] = [
      { key: 'detail', label: tr('Inspect', '详情'), onClick: () => setDetailOrder(r) },
    ];
    if (r.status === 'DRAFT') {
      actions.push(
        {
          key: 'quote',
          label: tr('Send Quote', '报价待确认'),
          onClick: () => {
            setQuoteTarget(r);
            quoteForm.resetFields();
            quoteForm.setFieldsValue({ quotedAmount: Number(r.actualFeeAmount ?? 0), currency: r.currency });
          },
        },
        { key: 'freeze', label: tr('Approve & Freeze', '直接锁库'), onClick: () => void handleFreeze(r) },
      );
    }
    if (r.status === 'QUOTED_PENDING_CONFIRM') {
      actions.push({
        key: 'confirmFreeze',
        label: tr('Confirm & Freeze', '确认报价锁库'),
        onClick: () => void handleFreeze(r),
      });
    }
    if (r.status === 'MATERIAL_FROZEN') {
      actions.push({ key: 'start', label: tr('Start Work', '领单开工'), onClick: () => void handleStart(r) });
    }
    if (r.status === 'IN_PROGRESS') {
      actions.push({
        key: 'qc',
        label: tr('Submit QC', '提报质检'),
        onClick: () => {
          setQcTarget(r);
          qcForm.resetFields();
          qcForm.setFieldsValue({ laborMinutes: r.laborMinutes || 15 });
        },
      });
    }
    if (r.status === 'QC_REVIEW') {
      actions.push(
        { key: 'approve', label: tr('Approve & Convert Stock', '质检通过入账'), onClick: () => void handleApproveQc(r) },
        {
          key: 'reject',
          label: tr('Reject Rework', '驳回返工'),
          danger: true,
          onClick: () => {
            setRejectTarget(r);
            rejectForm.resetFields();
          },
        },
      );
    }
    if (!['COMPLETED', 'CANCELLED'].includes(r.status)) {
      actions.push(
        {
          key: 'fee',
          label: tr('Add Fee', '追加费用'),
          onClick: () => {
            setFeeTarget(r);
            feeForm.resetFields();
            feeForm.setFieldsValue({ qty: 1, unitPrice: 0.5, billable: true });
          },
        },
        { key: 'cancel', label: tr('Cancel', '取消'), danger: true, onClick: () => void handleCancel(r) },
      );
    }
    return actions;
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('VAS Work Orders (Relabel · Refurbish · Kitting)', 'VAS 增值服务工单引擎')}
        subtitle={tr(
          'Monetize high-margin warehouse services (FNSKU relabeling, RMA refurbish, kitting) with atomic inventory conversion, storage-age inheritance & automatic monthly billing',
          'FNSKU 换标、退件翻新、组合拆装工单闭环：FIFO 锁库 → 车间作业 → 质检留证 → 原子库存转换（继承原库龄）+ 自动汇入月结账单',
        )}
        extra={
          <>
            <button type="button" onClick={() => void loadList()} className="v4-btn-ghost">
              <IconRefresh className={loading ? 'animate-spin' : ''} />
              <span>{tr('Refresh', '刷新')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                createForm.resetFields();
                createForm.setFieldsValue({
                  vasType: 'FNSKU_RELABEL',
                  lines: [
                    { direction: 'CONSUME_SOURCE', fromInventoryStatus: 'QUALIFIED', plannedQty: 10 },
                    { direction: 'PRODUCE_TARGET', fromInventoryStatus: 'QUALIFIED', plannedQty: 10 },
                  ],
                  feeItems: [{ itemCode: 'LABEL_FNSKU', feeName: tr('FNSKU Relabeling Fee', 'FNSKU 换标贴标费'), qty: 10, unitPrice: 0.45, billable: true }],
                });
                setCreateOpen(true);
              }}
              className="v4-btn-primary"
            >
              <IconPlus />
              <span>{tr('New VAS Work Order', '新建 VAS 工单')}</span>
            </button>
          </>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <V4KpiCard
          icon={<IconWarehouse size={22} />}
          tone="primary"
          label={tr('Active in Workshop', '锁库/车间作业中')}
          value={kpis.active}
        />
        <V4KpiCard
          icon={<IconAlert size={22} />}
          tone="amber"
          label={tr('Pending QC Review', '待质检复核')}
          value={kpis.qc}
        />
        <V4KpiCard
          icon={<IconAlert size={22} />}
          tone="chart2"
          label={tr('Awaiting Client Quote Approval', '待货主确认报价')}
          value={kpis.pendingQuote}
        />
        <V4KpiCard
          icon={<IconFinance size={22} />}
          tone="green"
          label={tr('Completed VAS Revenue', '已完工增值收入')}
          value={kpis.revenue.toFixed(2)}
        />
      </div>

      <V4Card
        title={tr('VAS Work Order Queue', 'VAS 工单列表')}
        extra={
          <Space wrap size={8}>
            <Input
              allowClear
              style={{ width: 190 }}
              placeholder={tr('Search VAS No / customer...', '搜索工单号/客户…')}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
            <Select
              allowClear
              style={{ width: 165 }}
              placeholder={tr('Service Type', '服务类型')}
              value={typeFilter}
              onChange={setTypeFilter}
              options={VAS_TYPE_OPTIONS.map((t) => ({ value: t.value, label: tr(t.en, t.zh) }))}
            />
            <Select
              allowClear
              style={{ width: 165 }}
              placeholder={tr('Status', '状态')}
              value={statusFilter}
              onChange={setStatusFilter}
              options={Object.entries(STATUS_META).map(([k, v]) => ({ value: k, label: tr(v.en, v.zh) }))}
            />
          </Space>
        }
      >
        <V4DataTable<any>
          rowKey="id"
          loading={loading}
          dataSource={rows}
          columns={columns}
          pagination={false}
          rowActions={getRowActions}
        />
      </V4Card>

      {/* Create VAS Modal */}
      <Modal
        title={tr('Create VAS Work Order', '新建 VAS 增值服务工单')}
        open={createOpen}
        onOk={() => void handleCreate()}
        confirmLoading={saving}
        onCancel={() => setCreateOpen(false)}
        width={760}
        destroyOnHidden
      >
        <Form form={createForm} layout="vertical">
          <div className="grid grid-cols-3 gap-3">
            <Form.Item name="customerId" label={tr('Customer', '货主')} rules={[{ required: true }]}>
              <Select
                showSearch
                optionFilterProp="label"
                options={customers.map((c) => ({ value: c.id, label: formatCustomerLabel(c) }))}
              />
            </Form.Item>
            <Form.Item name="warehouseId" label={tr('Warehouse', '仓库')} rules={[{ required: true }]}>
              <Select options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))} />
            </Form.Item>
            <Form.Item name="vasType" label={tr('VAS Type', '服务类型')} rules={[{ required: true }]}>
              <Select options={VAS_TYPE_OPTIONS.map((t) => ({ value: t.value, label: tr(t.en, t.zh) }))} />
            </Form.Item>
          </div>

          <div className="mb-1 text-[12.5px] font-bold">{tr('Source & Target Inventory Lines', '源消耗与目标产出明细')}</div>
          <Form.List name="lines">
            {(fields, { add, remove }) => (
              <div className="space-y-2 mb-4">
                {fields.map(({ key, name, ...rest }) => (
                  <div key={key} className="grid grid-cols-12 gap-2 items-center rounded-lg border border-v4-border p-2">
                    <Form.Item {...rest} name={[name, 'direction']} className="col-span-3 mb-0" rules={[{ required: true }]}>
                      <Select
                        options={[
                          { value: 'CONSUME_SOURCE', label: tr('Consume Source', '扣减源 SKU') },
                          { value: 'PRODUCE_TARGET', label: tr('Produce Target', '产出新 SKU') },
                        ]}
                      />
                    </Form.Item>
                    <Form.Item {...rest} name={[name, 'productId']} className="col-span-3 mb-0" rules={[{ required: true }]}>
                      <Select
                        showSearch
                        optionFilterProp="label"
                        placeholder="SKU"
                        options={products
                          .filter((p) => !selectedCreateCustomerId || p.customerId === selectedCreateCustomerId)
                          .map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))}
                      />
                    </Form.Item>
                    <Form.Item {...rest} name={[name, 'fromInventoryStatus']} className="col-span-2 mb-0">
                      <Select
                        options={[
                          { value: 'QUALIFIED', label: tr('Qualified', '合格品') },
                          { value: 'DAMAGED', label: tr('Damaged (RMA)', '残品(翻新)') },
                          { value: 'PENDING_CHECK', label: tr('Pending QC', '待检') },
                        ]}
                      />
                    </Form.Item>
                    <Form.Item {...rest} name={[name, 'targetLocationId']} className="col-span-2 mb-0">
                      <Select
                        allowClear
                        showSearch
                        optionFilterProp="label"
                        placeholder={tr('Target Bin', '目标库位')}
                        options={locations
                          .filter((l) => !selectedCreateWarehouseId || l.warehouseId === selectedCreateWarehouseId)
                          .map((l) => ({ value: l.id, label: l.code }))}
                      />
                    </Form.Item>
                    <Form.Item {...rest} name={[name, 'plannedQty']} className="col-span-1 mb-0" rules={[{ required: true }]}>
                      <InputNumber min={1} style={{ width: '100%' }} />
                    </Form.Item>
                    <div className="col-span-1 text-right">
                      <Button type="text" danger icon={<MinusCircleOutlined />} onClick={() => remove(name)} />
                    </div>
                  </div>
                ))}
                <Button type="dashed" size="small" icon={<PlusOutlined />} onClick={() => add({ direction: 'PRODUCE_TARGET', fromInventoryStatus: 'QUALIFIED', plannedQty: 1 })}>
                  {tr('Add Line', '添加转换行')}
                </Button>
              </div>
            )}
          </Form.List>

          <div className="mb-1 text-[12.5px] font-bold">{tr('Billable VAS Fee Items', '增值计费明细（完工自动汇入月结账单）')}</div>
          <Form.List name="feeItems">
            {(fields, { add, remove }) => (
              <div className="space-y-2 mb-3">
                {fields.map(({ key, name, ...rest }) => (
                  <div key={key} className="grid grid-cols-12 gap-2 items-center">
                    <Form.Item {...rest} name={[name, 'itemCode']} className="col-span-3 mb-0" rules={[{ required: true }]}>
                      <Input placeholder="LABEL_FNSKU" />
                    </Form.Item>
                    <Form.Item {...rest} name={[name, 'feeName']} className="col-span-4 mb-0" rules={[{ required: true }]}>
                      <Input placeholder={tr('Fee Name', '费用名称')} />
                    </Form.Item>
                    <Form.Item {...rest} name={[name, 'qty']} className="col-span-2 mb-0" rules={[{ required: true }]}>
                      <InputNumber min={0.01} placeholder="Qty" style={{ width: '100%' }} />
                    </Form.Item>
                    <Form.Item {...rest} name={[name, 'unitPrice']} className="col-span-2 mb-0" rules={[{ required: true }]}>
                      <InputNumber min={0} step={0.1} placeholder="Unit $" style={{ width: '100%' }} />
                    </Form.Item>
                    <div className="col-span-1 text-right">
                      <Button type="text" danger icon={<MinusCircleOutlined />} onClick={() => remove(name)} />
                    </div>
                  </div>
                ))}
                <Button type="dashed" size="small" icon={<PlusOutlined />} onClick={() => add({ itemCode: 'LABOR_FEE', feeName: tr('Refurbishment Labor Fee', '人工翻新费'), qty: 1, unitPrice: 1.0, billable: true })}>
                  {tr('Add Fee Item', '添加收费项')}
                </Button>
              </div>
            )}
          </Form.List>

          <Form.Item name="remark" label={tr('Remark', '作业说明')}>
            <Input.TextArea rows={2} placeholder={tr('FNSKU replacement instructions / kitting ratio', '填写换标要求、组合配比或翻新标准')} />
          </Form.Item>
        </Form>
      </Modal>

      {/* Quote Modal */}
      <Modal
        title={tr(`Send Quote · ${quoteTarget?.vasNo ?? ''}`, `提交报价待货主确认 · ${quoteTarget?.vasNo ?? ''}`)}
        open={Boolean(quoteTarget)}
        onOk={() => void handleSubmitQuote()}
        confirmLoading={saving}
        onCancel={() => setQuoteTarget(null)}
      >
        <Form form={quoteForm} layout="vertical">
          <Form.Item name="quotedAmount" label={tr('Quoted Total Amount', '报价总额')} rules={[{ required: true }]}>
            <InputNumber min={0} step={5} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="remark" label={tr('Quote Note', '报价说明')}>
            <Input.TextArea rows={2} />
          </Form.Item>
        </Form>
      </Modal>

      {/* Submit QC Modal */}
      <Modal
        title={tr(`Submit to QC · ${qcTarget?.vasNo ?? ''}`, `车间完工提报质检 · ${qcTarget?.vasNo ?? ''}`)}
        open={Boolean(qcTarget)}
        onOk={() => void handleSubmitQc()}
        confirmLoading={saving}
        onCancel={() => setQcTarget(null)}
      >
        <Form form={qcForm} layout="vertical">
          <Form.Item name="laborMinutes" label={tr('Actual Labor Minutes', '实耗人工工时（分钟）')}>
            <InputNumber min={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="evidencePhotosText" label={tr('Evidence Photo URLs (one per line)', '完工/换标前后对比照片 URL（每行一个）')}>
            <Input.TextArea rows={3} placeholder="https://cdn.example.com/vas-before.jpg" />
          </Form.Item>
          <Form.Item name="remark" label={tr('Completion Note', '完工备注')}>
            <Input />
          </Form.Item>
        </Form>
      </Modal>

      {/* Reject QC Modal */}
      <Modal
        title={tr(`Reject QC · ${rejectTarget?.vasNo ?? ''}`, `质检驳回返工 · ${rejectTarget?.vasNo ?? ''}`)}
        open={Boolean(rejectTarget)}
        onOk={() => void handleRejectQc()}
        confirmLoading={saving}
        onCancel={() => setRejectTarget(null)}
      >
        <Form form={rejectForm} layout="vertical">
          <Form.Item name="reason" label={tr('Rework Reason', '驳回原因')} rules={[{ required: true }]}>
            <Input.TextArea rows={3} placeholder={tr('e.g. FNSKU label skewed on 3 units', '例如：3 件商品 FNSKU 条码贴歪无法扫描')} />
          </Form.Item>
        </Form>
      </Modal>

      {/* Add Fee Modal */}
      <Modal
        title={tr(`Add Fee Item · ${feeTarget?.vasNo ?? ''}`, `追加增值收费项 · ${feeTarget?.vasNo ?? ''}`)}
        open={Boolean(feeTarget)}
        onOk={() => void handleAddFee()}
        confirmLoading={saving}
        onCancel={() => setFeeTarget(null)}
      >
        <Form form={feeForm} layout="vertical">
          <Form.Item name="itemCode" label={tr('Item Code', '费用编码')} rules={[{ required: true }]}>
            <Input placeholder="POLYBAG / LABEL_FNSKU" />
          </Form.Item>
          <Form.Item name="feeName" label={tr('Fee Name', '费用名称')} rules={[{ required: true }]}>
            <Input placeholder={tr('Polybag Repack', '更换透明防尘袋')} />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="qty" label={tr('Quantity', '数量')} rules={[{ required: true }]}>
              <InputNumber min={0.01} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="unitPrice" label={tr('Unit Price', '单价')} rules={[{ required: true }]}>
              <InputNumber min={0} step={0.1} style={{ width: '100%' }} />
            </Form.Item>
          </div>
        </Form>
      </Modal>

      {/* Detail Drawer */}
      <Drawer
        title={detailOrder ? `VAS ${detailOrder.vasNo}` : ''}
        open={Boolean(detailOrder)}
        onClose={() => setDetailOrder(null)}
        width="min(720px, 100vw)"
        extra={
          detailOrder?.status === 'QC_REVIEW' ? (
            <Popconfirm
              title={tr('Approve QC and atomically convert inventory & post billing?', '确认质检通过并立即执行原子库存转换与入账？')}
              onConfirm={() => void handleApproveQc(detailOrder)}
            >
              <Button type="primary">{tr('Approve QC & Complete', '质检通过完工入账')}</Button>
            </Popconfirm>
          ) : null
        }
      >
        {detailOrder && (
          <div className="space-y-4">
            <Descriptions size="small" bordered column={2}>
              <Descriptions.Item label={tr('VAS No.', '工单号')}><span className="v4-mono font-bold">{detailOrder.vasNo}</span></Descriptions.Item>
              <Descriptions.Item label={tr('Service Type', '服务类型')}>{typeLabel(detailOrder.vasType)}</Descriptions.Item>
              <Descriptions.Item label={tr('Customer', '货主')}>{detailOrder.customer?.name}</Descriptions.Item>
              <Descriptions.Item label={tr('Warehouse', '仓库')}>{detailOrder.warehouse?.code}</Descriptions.Item>
              <Descriptions.Item label={tr('Quoted / Actual Fee', '报价 / 实收费用')}>
                {detailOrder.quotedAmount != null ? `${detailOrder.quotedAmount} / ` : ''}
                <strong>{Number(detailOrder.actualFeeAmount ?? 0).toFixed(2)} {detailOrder.currency}</strong>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Labor Minutes', '实耗工时')}>{detailOrder.laborMinutes ?? 0} min</Descriptions.Item>
              {detailOrder.qcRejectReason && (
                <Descriptions.Item label={tr('Last QC Rejection', '上次驳回原因')} span={2}>
                  <span className="text-rose-600">{detailOrder.qcRejectReason}</span>
                </Descriptions.Item>
              )}
              <Descriptions.Item label={tr('Remark', '备注')} span={2}>{detailOrder.remark || '—'}</Descriptions.Item>
            </Descriptions>

            <div>
              <h4 className="mb-2 font-semibold">{tr('Inventory Conversion Lines', '库存转换明细')}</h4>
              <Table
                rowKey="id"
                size="small"
                pagination={false}
                dataSource={detailOrder.lines ?? []}
                columns={[
                  {
                    title: tr('Direction', '方向'),
                    dataIndex: 'direction',
                    render: (v: string) => <Tag color={v === 'CONSUME_SOURCE' ? 'volcano' : 'green'}>{v}</Tag>,
                  },
                  { title: 'SKU', render: (_: unknown, l: any) => <span className="v4-mono font-semibold">{l.product?.sku}</span> },
                  { title: tr('From Status', '源状态'), dataIndex: 'fromInventoryStatus' },
                  { title: tr('Target Bin', '目标库位'), render: (_: unknown, l: any) => l.targetLocation?.code || '—' },
                  { title: tr('New FNSKU', '新 FNSKU'), dataIndex: 'newFnsku', render: (v?: string) => v || '—' },
                  { title: tr('Plan / Done / Scrap', '计划/完工/损耗'), render: (_: unknown, l: any) => `${l.plannedQty} / ${l.completedQty} / ${l.scrapQty}` },
                ]}
              />
            </div>

            <div>
              <h4 className="mb-2 font-semibold">{tr('Billable VAS Fees', '计费明细')}</h4>
              <Table
                rowKey="id"
                size="small"
                pagination={false}
                dataSource={detailOrder.feeItems ?? []}
                columns={[
                  { title: tr('Code', '编码'), dataIndex: 'itemCode', render: (v: string) => <span className="v4-mono">{v}</span> },
                  { title: tr('Fee Name', '名称'), dataIndex: 'feeName' },
                  { title: tr('Qty', '数量'), dataIndex: 'qty' },
                  { title: tr('Unit Price', '单价'), dataIndex: 'unitPrice' },
                  { title: tr('Amount', '小计'), dataIndex: 'amount', render: (v: number) => <strong>{Number(v).toFixed(2)}</strong> },
                  { title: tr('Billable', '计入账单'), dataIndex: 'billable', render: (v: boolean) => <Tag color={v ? 'green' : 'default'}>{v ? 'YES' : 'NO'}</Tag> },
                ]}
              />
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
};

export default VasWorkOrdersPage;
