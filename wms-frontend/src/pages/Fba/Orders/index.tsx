import React, { useCallback, useEffect, useState } from 'react';
import { Button, Descriptions, Drawer, Form, Input, InputNumber, Modal, Select, Space, Table, Tabs, Tag } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { formatCustomerLabel } from '../../../utils/customerLabel';
import { V4Card, V4PageHeader, V4Segmented } from '../../../components/v4';

const STATUS_COLOR: Record<string, string> = {
  PENDING: 'default',
  ALLOCATED: 'blue',
  PICKING: 'processing',
  PICKED: 'cyan',
  PACKED: 'purple',
  LABELED: 'geekblue',
  DISPATCHED: 'green',
  CANCELLED: 'red',
};

const FbaOrdersPage: React.FC = () => {
  const { tr } = useI18n();
  const [view, setView] = useState<'all' | 'picking'>('all');
  const [rows, setRows] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [fcs, setFcs] = useState<any[]>([]);
  const [feeRules, setFeeRules] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [detail, setDetail] = useState<any>(null);
  const [chargeOpen, setChargeOpen] = useState(false);
  const [dispatchTarget, setDispatchTarget] = useState<any>(null);

  const [createForm] = Form.useForm();
  const [chargeForm] = Form.useForm();
  const [dispatchForm] = Form.useForm();
  const selectedCustId = Form.useWatch('customerId', createForm);

  const loadMeta = useCallback(async () => {
    try {
      const [cRes, pRes, fcRes, rRes]: any[] = await Promise.all([
        request.get('/customers', { params: { pageSize: 200 } }),
        request.get('/products', { params: { pageSize: 500 } }),
        request.get('/fba/fc-addresses'),
        request.get('/fba/fee-rules'),
      ]);
      setCustomers(Array.isArray(cRes?.data) ? cRes.data : []);
      setProducts(Array.isArray(pRes?.data) ? pRes.data : []);
      setFcs(Array.isArray(fcRes?.data) ? fcRes.data : []);
      setFeeRules(Array.isArray(rRes?.data) ? rRes.data : []);
    } catch {
      // handled by interceptor
    }
  }, []);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    try {
      const res: any = await request.get('/fba/orders', {
        params: view === 'picking' ? { pickingOnly: 'true' } : {},
      });
      setRows(Array.isArray(res?.data) ? res.data : []);
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, [view]);

  useEffect(() => {
    loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  const openDetail = async (id: string) => {
    const res: any = await request.get(`/fba/orders/${id}`);
    setDetail(res?.data ?? null);
  };

  const handleCreate = async () => {
    const v = await createForm.validateFields();
    await request.post('/fba/orders', {
      customerId: v.customerId,
      fcCode: v.fcCode,
      amazonShipmentId: v.amazonShipmentId || undefined,
      referenceId: v.referenceId || undefined,
      remark: v.remark || undefined,
      items: [{ productId: v.productId, fnsku: v.fnsku || undefined, requiredQty: v.requiredQty }],
    });
    message.success(tr('FBA order created', 'FBA 订单已创建'));
    setCreateOpen(false);
    createForm.resetFields();
    loadOrders();
  };

  const runAction = async (id: string, endpoint: string, body: Record<string, unknown>, okMsg: string) => {
    await request.post(`/fba/orders/${id}/${endpoint}`, body);
    message.success(okMsg);
    loadOrders();
    if (detail?.id === id) openDetail(id);
  };

  const handleDispatch = async () => {
    if (!dispatchTarget) return;
    const v = await dispatchForm.validateFields();
    await request.post(`/fba/orders/${dispatchTarget.id}/dispatch`, v);
    message.success(tr('FBA order dispatched & inventory deducted', 'FBA 订单已签出并扣减库存'));
    setDispatchTarget(null);
    dispatchForm.resetFields();
    loadOrders();
    if (detail?.id === dispatchTarget.id) openDetail(dispatchTarget.id);
  };

  const handleAddCharge = async () => {
    if (!detail) return;
    const v = await chargeForm.validateFields();
    await request.post('/fba/charges', {
      customerId: detail.customerId,
      fbaOrderId: detail.id,
      feeRuleCode: v.feeRuleCode || undefined,
      feeName: v.feeName || undefined,
      qty: v.qty,
      unitPrice: v.unitPrice,
      remark: v.remark || undefined,
    });
    message.success(tr('FBA charge recorded & linked to monthly billing', 'FBA 手工收费已登记并自动计入当期月结账单'));
    setChargeOpen(false);
    chargeForm.resetFields();
    openDetail(detail.id);
  };

  const custProducts = selectedCustId ? products.filter((p) => p.customerId === selectedCustId) : products;

  return (
    <div className="space-y-4">
      <V4PageHeader
        title={tr('FBA Orders & Picking', 'FBA 订单与拣货管理')}
        subtitle={tr(
          'Manage Amazon FBA prep orders, unified inventory reservation, picking queue, audit logs & manual charges.',
          '管理 FBA 备货移仓订单、统一库存预占扣减、FBA 拣货队列、订单全生命周期日志与 FBA 手工收费。',
        )}
        extra={
          <Space>
            <V4Segmented
              value={view}
              onChange={(v) => setView(v as 'all' | 'picking')}
              options={[
                { value: 'all', label: tr('All FBA Orders', 'FBA 订单列表') },
                { value: 'picking', label: tr('Picking Queue', 'FBA 拣货列表') },
              ]}
            />
            <Button type="primary" onClick={() => setCreateOpen(true)}>
              {tr('New FBA Order', '新建 FBA 订单')}
            </Button>
          </Space>
        }
      />

      <V4Card>
        <Table
          rowKey="id"
          size="small"
          loading={loading}
          dataSource={rows}
          scroll={{ x: 'max-content' }}
          columns={[
            {
              title: tr('FBA Order No', 'FBA 单号'),
              dataIndex: 'orderNo',
              render: (v, r) => (
                <button type="button" className="border-0 bg-transparent p-0 font-mono font-bold text-v4-primary hover:underline cursor-pointer" onClick={() => openDetail(r.id)}>
                  {v}
                </button>
              ),
            },
            { title: tr('Customer', '客户'), render: (_, r) => r.customer ? `${r.customer.code} · ${r.customer.name}` : '—' },
            { title: 'FC', dataIndex: 'fcCode', render: (v) => <Tag color="blue">{v}</Tag> },
            { title: 'Amazon ID', dataIndex: 'amazonShipmentId', render: (v) => v || '—' },
            { title: tr('Qty / Boxes', '件数 / 箱数'), render: (_, r) => `${r.totalQty} / ${r.totalCartons}` },
            { title: tr('Charge Wt', '计费重'), dataIndex: 'totalChargeWeightKg', render: (v) => `${v} kg` },
            {
              title: tr('Status', '状态'),
              dataIndex: 'status',
              render: (v: string) => <Tag color={STATUS_COLOR[v] || 'default'}>{v}</Tag>,
            },
            {
              title: tr('Actions', '操作'),
              render: (_, r) => (
                <Space size="small">
                  {r.status === 'PENDING' && (
                    <Button size="small" type="primary" onClick={() => runAction(r.id, 'allocate', {}, tr('Inventory allocated', '已预占库存'))}>
                      {tr('Allocate', '分配库存')}
                    </Button>
                  )}
                  {['ALLOCATED', 'PICKING'].includes(r.status) && (
                    <Button size="small" type="primary" onClick={() => runAction(r.id, 'pick', { completeAll: true }, tr('Picking completed', '拣货完成'))}>
                      {tr('Complete Pick', '完成拣货')}
                    </Button>
                  )}
                  {['PACKED', 'LABELED'].includes(r.status) && (
                    <Button size="small" type="primary" onClick={() => setDispatchTarget(r)}>
                      {tr('Dispatch', '签出')}
                    </Button>
                  )}
                  {['PENDING', 'ALLOCATED', 'PICKING', 'PICKED', 'PACKED'].includes(r.status) && (
                    <Button size="small" danger onClick={() => runAction(r.id, 'cancel', {}, tr('Order cancelled & stock released', '已取消并释放预占库存'))}>
                      {tr('Cancel', '取消')}
                    </Button>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </V4Card>

      <Drawer
        open={!!detail}
        title={detail ? `${tr('FBA Order Detail', 'FBA 订单详情')} — ${detail.orderNo}` : ''}
        width={780}
        onClose={() => setDetail(null)}
        extra={
          detail && (
            <Button type="primary" onClick={() => setChargeOpen(true)}>
              {tr('+ Manual FBA Charge', '+ FBA 手工收费')}
            </Button>
          )
        }
      >
        {detail && (
          <Tabs
            items={[
              {
                key: 'info',
                label: tr('Items & Cartons', '明细与箱规'),
                children: (
                  <div className="space-y-4">
                    <Descriptions bordered size="small" column={2}>
                      <Descriptions.Item label={tr('Order No', '单号')}><span className="font-mono font-bold">{detail.orderNo}</span></Descriptions.Item>
                      <Descriptions.Item label="FC"><Tag color="blue">{detail.fcCode}</Tag></Descriptions.Item>
                      <Descriptions.Item label={tr('Status', '状态')}><Tag color={STATUS_COLOR[detail.status]}>{detail.status}</Tag></Descriptions.Item>
                      <Descriptions.Item label="Amazon Shipment">{detail.amazonShipmentId || '—'}</Descriptions.Item>
                      <Descriptions.Item label={tr('Carrier / Tracking', '承运商 / 运单')}>{detail.carrier ? `${detail.carrier} · ${detail.trackingNo}` : '—'}</Descriptions.Item>
                      <Descriptions.Item label={tr('Total Weight', '实重 / 计费重')}>{detail.totalActualWeightKg} / {detail.totalChargeWeightKg} kg</Descriptions.Item>
                    </Descriptions>
                    <Table<any>
                      rowKey="id"
                      size="small"
                      pagination={false}
                      dataSource={detail.items ?? []}
                      columns={[
                        { title: 'SKU', render: (_, r) => <span className="font-mono">{r.product?.sku}</span> },
                        { title: 'FNSKU', dataIndex: 'fnsku', render: (v) => v || '—' },
                        { title: tr('Req', '需求'), dataIndex: 'requiredQty' },
                        { title: tr('Picked', '已拣'), dataIndex: 'pickedQty' },
                        { title: tr('Packed', '已箱'), dataIndex: 'packedQty' },
                        { title: tr('Labeled', '已贴标'), dataIndex: 'labeledQty' },
                      ]}
                    />
                    <Table<any>
                      rowKey="id"
                      size="small"
                      pagination={false}
                      dataSource={detail.cartons ?? []}
                      columns={[
                        { title: tr('Carton No', '箱号'), dataIndex: 'cartonNo', render: (v) => <span className="font-mono font-semibold">{v}</span> },
                        { title: tr('Dims (cm)', '尺寸'), render: (_, r) => `${r.lengthCm}×${r.widthCm}×${r.heightCm}` },
                        { title: tr('Actual / Charge', '实重 / 计费重'), render: (_, r) => `${r.remeasuredWeightKg ?? r.actualWeightKg} / ${r.chargeWeightKg} kg` },
                        {
                          title: tr('Compliance', '合规提示'),
                          render: (_, r) => (
                            <Space size={4}>
                              {r.isOverweight && <Tag color="red">TEAM LIFT &gt;22.7kg</Tag>}
                              {r.isOversize && <Tag color="orange">OVERSIZE &gt;63.5cm</Tag>}
                              {r.labelVerified && <Tag color="green">LABELED</Tag>}
                            </Space>
                          ),
                        },
                      ]}
                    />
                  </div>
                ),
              },
              {
                key: 'charges',
                label: tr(`FBA Charges (${detail.charges?.length ?? 0})`, `手工与增值收费 (${detail.charges?.length ?? 0})`),
                children: (
                  <Table<any>
                    rowKey="id"
                    size="small"
                    pagination={false}
                    dataSource={detail.charges ?? []}
                    columns={[
                      { title: tr('Fee', '费项'), dataIndex: 'feeName' },
                      { title: tr('Qty', '数量'), dataIndex: 'qty' },
                      { title: tr('Unit Price', '单价'), render: (_, r) => `${r.unitPriceSnapshot} ${r.currency}` },
                      { title: tr('Total', '金额'), render: (_, r) => <span className="font-mono font-bold">{r.totalAmount} {r.currency}</span> },
                      { title: tr('Time', '时间'), dataIndex: 'chargedAt', render: (v: string) => v?.slice(0, 19).replace('T', ' ') },
                    ]}
                  />
                ),
              },
              {
                key: 'logs',
                label: tr(`Order Logs (${detail.logs?.length ?? 0})`, `FBA 订单日志 (${detail.logs?.length ?? 0})`),
                children: (
                  <Table
                    rowKey="id"
                    size="small"
                    pagination={false}
                    dataSource={detail.logs ?? []}
                    columns={[
                      { title: tr('Time', '时间'), dataIndex: 'createdAt', render: (v: string) => v?.slice(0, 19).replace('T', ' ') },
                      { title: tr('Action', '动作'), dataIndex: 'action', render: (v) => <Tag>{v}</Tag> },
                      { title: tr('Description', '日志说明'), dataIndex: 'description' },
                    ]}
                  />
                ),
              },
            ]}
          />
        )}
      </Drawer>

      <Modal open={createOpen} title={tr('New FBA Order', '新建 FBA 备货订单')} onCancel={() => setCreateOpen(false)} onOk={handleCreate}>
        <Form form={createForm} layout="vertical" initialValues={{ requiredQty: 10 }}>
          <Form.Item name="customerId" label={tr('Customer', '客户')} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={customers.map((c) => ({ value: c.id, label: formatCustomerLabel(c) }))} />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="fcCode" label={tr('Amazon FC', '目标 FC 仓')} rules={[{ required: true }]}>
              <Select showSearch options={fcs.map((f) => ({ value: f.fcCode, label: `${f.fcCode} (${f.countryCode} · ${f.city})` }))} />
            </Form.Item>
            <Form.Item name="amazonShipmentId" label="Amazon Shipment ID"><Input placeholder="FBA17ABC1234" /></Form.Item>
          </div>
          <Form.Item name="productId" label="SKU" rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={custProducts.map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))} />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="fnsku" label="FNSKU"><Input placeholder="X001ABCDEF" /></Form.Item>
            <Form.Item name="requiredQty" label={tr('Qty', '需求数量')} rules={[{ required: true }]}><InputNumber min={1} className="w-full" /></Form.Item>
          </div>
        </Form>
      </Modal>

      <Modal open={!!dispatchTarget} title={tr(`Dispatch ${dispatchTarget?.orderNo ?? ''}`, `FBA 订单签出 — ${dispatchTarget?.orderNo ?? ''}`)} onCancel={() => setDispatchTarget(null)} onOk={handleDispatch}>
        <Form form={dispatchForm} layout="vertical">
          <Form.Item name="carrier" label={tr('Carrier', '承运商 / 卡派')} rules={[{ required: true }]}><Input placeholder="UPS / Amazon Partnered LTL" /></Form.Item>
          <Form.Item name="trackingNo" label={tr('Tracking / PRO No', '运单号 / PRO 号')} rules={[{ required: true }]}><Input /></Form.Item>
        </Form>
      </Modal>

      <Modal open={chargeOpen} title={tr('Log Manual FBA Charge', '登记 FBA 手工/增值收费')} onCancel={() => setChargeOpen(false)} onOk={handleAddCharge}>
        <Form form={chargeForm} layout="vertical" initialValues={{ qty: 1 }}>
          <Form.Item name="feeRuleCode" label={tr('Fee Rule (Optional auto-price)', '选用 FBA 费用规则（可选自动带单价）')}>
            <Select allowClear options={feeRules.map((r) => ({ value: r.code, label: `${r.code} · ${r.name} (${r.unitPrice} ${r.currency})` }))} />
          </Form.Item>
          <Form.Item name="feeName" label={tr('Custom Fee Name (if no rule)', '自定义费项名称')}><Input /></Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="qty" label={tr('Qty', '数量')} rules={[{ required: true }]}><InputNumber min={1} className="w-full" /></Form.Item>
            <Form.Item name="unitPrice" label={tr('Unit Price Override', '单价（留空用规则价）')}><InputNumber min={0} step={0.1} precision={2} className="w-full" /></Form.Item>
          </div>
          <Form.Item name="remark" label={tr('Remark', '备注')}><Input /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default FbaOrdersPage;
