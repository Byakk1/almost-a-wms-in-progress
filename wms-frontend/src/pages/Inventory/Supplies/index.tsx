import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, Modal, Select, Space, Table, Tabs, Tag } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { formatCustomerLabel } from '../../../utils/customerLabel';
import { V4Card, V4PageHeader } from '../../../components/v4';

interface PackagingMaterialRow {
  id: string;
  code: string;
  name: string;
  category: string;
  lengthCm?: number | string | null;
  widthCm?: number | string | null;
  heightCm?: number | string | null;
  unitPrice: number | string;
  currency: string;
  stockQty: number;
  safetyStock: number;
  isActive: boolean;
  warehouse?: { code: string; name: string };
}

interface ConsumptionRow {
  id: string;
  orderNo?: string | null;
  qty: number;
  unitPriceSnapshot: number | string;
  currency: string;
  totalAmount: number | string;
  billable: boolean;
  consumedAt: string;
  material?: { code: string; name: string };
  customer?: { code: string; name: string };
}

interface PickCartRow {
  id: string;
  code: string;
  name: string;
  slotCount: number;
  status: string;
  currentWaveId?: string | null;
  remark?: string | null;
}

const SuppliesPage: React.FC = () => {
  const { tr } = useI18n();
  const [materials, setMaterials] = useState<PackagingMaterialRow[]>([]);
  const [consumptions, setConsumptions] = useState<ConsumptionRow[]>([]);
  const [carts, setCarts] = useState<PickCartRow[]>([]);
  const [customers, setCustomers] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [loading, setLoading] = useState(false);

  const [matModalOpen, setMatModalOpen] = useState(false);
  const [restockTarget, setRestockTarget] = useState<PackagingMaterialRow | null>(null);
  const [restockQty, setRestockQty] = useState<number>(50);
  const [consumeOpen, setConsumeOpen] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);

  const [matForm] = Form.useForm();
  const [consumeForm] = Form.useForm();
  const [cartForm] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [mRes, cRes, kRes, cuRes]: any[] = await Promise.all([
        request.get('/warehouse-config/packaging'),
        request.get('/warehouse-config/packaging/consumptions'),
        request.get('/warehouse-config/pick-carts'),
        request.get('/customers', { params: { pageSize: 200 } }),
      ]);
      setMaterials(Array.isArray(mRes?.data) ? mRes.data : []);
      setConsumptions(Array.isArray(cRes?.data) ? cRes.data : []);
      setCarts(Array.isArray(kRes?.data) ? kRes.data : []);
      setCustomers(Array.isArray(cuRes?.data) ? cuRes.data : []);
    } catch {
      // interceptor handles errors
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleCreateMaterial = async () => {
    const values = await matForm.validateFields();
    await request.post('/warehouse-config/packaging', values);
    message.success(tr('Packaging material created', '包材已新建'));
    setMatModalOpen(false);
    matForm.resetFields();
    loadAll();
  };

  const handleRestock = async () => {
    if (!restockTarget) return;
    await request.post(`/warehouse-config/packaging/${restockTarget.id}/restock`, { qty: restockQty });
    message.success(tr('Stock replenished', '包材补货入库成功'));
    setRestockTarget(null);
    loadAll();
  };

  const handleConsume = async () => {
    const values = await consumeForm.validateFields();
    await request.post('/warehouse-config/packaging/consume', values);
    message.success(tr('Consumption recorded & queued for monthly billing', '包材消耗已扣减并自动计入当期应收账单'));
    setConsumeOpen(false);
    consumeForm.resetFields();
    loadAll();
  };

  const handleCreateCart = async () => {
    const values = await cartForm.validateFields();
    await request.post('/warehouse-config/pick-carts', values);
    message.success(tr('Pick cart created', '拣货车已创建'));
    setCartOpen(false);
    cartForm.resetFields();
    loadAll();
  };

  const toggleCartStatus = async (row: PickCartRow, nextStatus: string) => {
    await request.put(`/warehouse-config/pick-carts/${row.id}`, { status: nextStatus });
    message.success(tr('Cart status updated', '拣货车状态已更新'));
    loadAll();
  };

  return (
    <div className="space-y-4">
      <V4PageHeader
        title={tr('Packaging & Warehouse Supplies', '包材与仓内物品')}
        subtitle={tr(
          'Manage cartons/bags inventory, auto-billed consumption logs, and wave pick carts.',
          '管理包材库存与单价、查看联动月结账单的包材消耗流水，以及波次拣货车台账。',
        )}
        extra={
          <Space>
            <Button onClick={() => setConsumeOpen(true)}>
              {tr('Log Consumption', '登记包材消耗')}
            </Button>
            <Button type="primary" onClick={() => setMatModalOpen(true)}>
              {tr('New Packaging', '新建包材')}
            </Button>
          </Space>
        }
      />

      <V4Card>
        <Tabs
          items={[
            {
              key: 'materials',
              label: tr(`Packaging Catalog (${materials.length})`, `包材管理 (${materials.length})`),
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  loading={loading}
                  dataSource={materials}
                  columns={[
                    { title: tr('Code', '编码'), dataIndex: 'code', render: (v) => <span className="font-mono font-semibold">{v}</span> },
                    { title: tr('Name', '名称'), dataIndex: 'name' },
                    { title: tr('Category', '类别'), dataIndex: 'category', render: (v) => <Tag>{v}</Tag> },
                    {
                      title: tr('Dimensions (cm)', '尺寸 (cm)'),
                      render: (_, r) =>
                        r.lengthCm ? `${r.lengthCm}×${r.widthCm}×${r.heightCm}` : '—',
                    },
                    {
                      title: tr('Unit Price', '单价'),
                      render: (_, r) => <span className="font-mono">{r.unitPrice} {r.currency}</span>,
                    },
                    {
                      title: tr('Stock / Safety', '库存 / 安全阈值'),
                      render: (_, r) => (
                        <Tag color={r.stockQty <= r.safetyStock ? 'red' : 'green'}>
                          {r.stockQty} / {r.safetyStock}
                        </Tag>
                      ),
                    },
                    {
                      title: tr('Action', '操作'),
                      render: (_, r) => (
                        <Button size="small" onClick={() => { setRestockTarget(r); setRestockQty(100); }}>
                          {tr('Restock', '补货')}
                        </Button>
                      ),
                    },
                  ]}
                />
              ),
            },
            {
              key: 'consumptions',
              label: tr(`Consumption & Billing Log (${consumptions.length})`, `包材消耗对账 (${consumptions.length})`),
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  loading={loading}
                  dataSource={consumptions}
                  columns={[
                    { title: tr('Time', '消耗时间'), dataIndex: 'consumedAt', render: (v: string) => v?.slice(0, 19).replace('T', ' ') },
                    { title: tr('Customer', '客户'), render: (_, r) => r.customer ? `${r.customer.code} · ${r.customer.name}` : '—' },
                    { title: tr('Order No', '关联出库单'), dataIndex: 'orderNo', render: (v) => v ? <span className="font-mono">{v}</span> : '—' },
                    { title: tr('Material', '包材'), render: (_, r) => r.material ? `${r.material.code} (${r.material.name})` : '—' },
                    { title: tr('Qty', '数量'), dataIndex: 'qty', width: 70 },
                    { title: tr('Amount', '计费金额'), render: (_, r) => <span className="font-mono font-semibold">{r.totalAmount} {r.currency}</span> },
                    { title: tr('Billed', '纳入账单'), dataIndex: 'billable', render: (v: boolean) => <Tag color={v ? 'blue' : 'default'}>{v ? tr('Billable', '计费') : tr('Internal', '不计费')}</Tag> },
                  ]}
                />
              ),
            },
            {
              key: 'carts',
              label: tr(`Pick Carts (${carts.length})`, `拣货车列表 (${carts.length})`),
              children: (
                <div className="space-y-3">
                  <div className="flex justify-end">
                    <Button type="primary" size="small" onClick={() => setCartOpen(true)}>
                      {tr('Add Pick Cart', '新增拣货车')}
                    </Button>
                  </div>
                  <Table
                    rowKey="id"
                    size="small"
                    loading={loading}
                    dataSource={carts}
                    columns={[
                      { title: tr('Cart Code', '车号'), dataIndex: 'code', render: (v) => <span className="font-mono font-bold">{v}</span> },
                      { title: tr('Name', '名称'), dataIndex: 'name' },
                      { title: tr('Slots', '格口数'), dataIndex: 'slotCount' },
                      {
                        title: tr('Status', '状态'),
                        dataIndex: 'status',
                        render: (v: string) => (
                          <Tag color={v === 'IDLE' ? 'green' : v === 'IN_USE' ? 'blue' : 'orange'}>{v}</Tag>
                        ),
                      },
                      {
                        title: tr('Action', '切换状态'),
                        render: (_, r) => (
                          <Space>
                            {r.status !== 'IDLE' && (
                              <Button size="small" onClick={() => toggleCartStatus(r, 'IDLE')}>
                                {tr('Release', '置为空闲')}
                              </Button>
                            )}
                            {r.status !== 'MAINTENANCE' && (
                              <Button size="small" onClick={() => toggleCartStatus(r, 'MAINTENANCE')}>
                                {tr('Maintain', '报修维护')}
                              </Button>
                            )}
                          </Space>
                        ),
                      },
                    ]}
                  />
                </div>
              ),
            },
          ]}
        />
      </V4Card>

      <Modal
        open={matModalOpen}
        title={tr('New Packaging Material', '新建包材')}
        onCancel={() => setMatModalOpen(false)}
        onOk={handleCreateMaterial}
      >
        <Form form={matForm} layout="vertical" initialValues={{ category: 'CARTON', currency: 'CAD', unitPrice: 1.5, stockQty: 100, safetyStock: 20 }}>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="code" label={tr('Code', '包材编码')} rules={[{ required: true }]}><Input placeholder="BOX-M-3020" /></Form.Item>
            <Form.Item name="category" label={tr('Category', '类别')}>
              <Select options={['CARTON', 'BAG', 'TAPE', 'FILLER', 'PALLET'].map((v) => ({ value: v, label: v }))} />
            </Form.Item>
          </div>
          <Form.Item name="name" label={tr('Name', '名称')} rules={[{ required: true }]}><Input placeholder={tr('Medium Standard Carton 30x20x20cm', '中号标准纸箱 30x20x20cm')} /></Form.Item>
          <div className="grid grid-cols-3 gap-2">
            <Form.Item name="lengthCm" label={tr('Outer L (cm)', '外长 (cm)')}><InputNumber min={0} className="w-full" /></Form.Item>
            <Form.Item name="widthCm" label={tr('Outer W (cm)', '外宽 (cm)')}><InputNumber min={0} className="w-full" /></Form.Item>
            <Form.Item name="heightCm" label={tr('Outer H (cm)', '外高 (cm)')}><InputNumber min={0} className="w-full" /></Form.Item>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <Form.Item name="innerLengthCm" label={tr('Inner L (cm)', '内长 (3D)')}><InputNumber min={0} className="w-full" /></Form.Item>
            <Form.Item name="innerWidthCm" label={tr('Inner W (cm)', '内宽 (3D)')}><InputNumber min={0} className="w-full" /></Form.Item>
            <Form.Item name="innerHeightCm" label={tr('Inner H (cm)', '内高 (3D)')}><InputNumber min={0} className="w-full" /></Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Form.Item name="maxWeightKg" label={tr('Max Load (kg)', '最大承重 (kg)')}><InputNumber min={0} step={0.5} precision={3} className="w-full" /></Form.Item>
            <Form.Item name="tareWeightKg" label={tr('Tare Wt (kg)', '空箱皮重 (kg)')}><InputNumber min={0} step={0.05} precision={3} className="w-full" /></Form.Item>
          </div>
          <div className="grid grid-cols-4 gap-2">
            <Form.Item name="unitPrice" label={tr('Unit Price', '单价')}><InputNumber min={0} step={0.1} precision={2} className="w-full" /></Form.Item>
            <Form.Item name="currency" label={tr('Currency', '币种')}><Input maxLength={3} /></Form.Item>
            <Form.Item name="stockQty" label={tr('Init Stock', '初始库存')}><InputNumber min={0} className="w-full" /></Form.Item>
            <Form.Item name="safetyStock" label={tr('Safety', '安全库存')}><InputNumber min={0} className="w-full" /></Form.Item>
          </div>
        </Form>
      </Modal>

      <Modal
        open={!!restockTarget}
        title={tr(`Restock ${restockTarget?.code ?? ''}`, `包材补货 — ${restockTarget?.code ?? ''}`)}
        onCancel={() => setRestockTarget(null)}
        onOk={handleRestock}
      >
        <div className="space-y-2">
          <div className="text-[12.5px] text-v4-muted">
            {tr('Quantity to add into packaging stock:', '本次补货入库数量：')}
          </div>
          <InputNumber min={1} value={restockQty} onChange={(v) => setRestockQty(Number(v || 1))} className="w-full" />
        </div>
      </Modal>

      <Modal
        open={consumeOpen}
        title={tr('Log Packaging Consumption', '手工登记包材消耗')}
        onCancel={() => setConsumeOpen(false)}
        onOk={handleConsume}
      >
        <Form form={consumeForm} layout="vertical" initialValues={{ qty: 1, billable: true }}>
          <Form.Item name="materialId" label={tr('Packaging Material', '选择包材')} rules={[{ required: true }]}>
            <Select options={materials.map((m) => ({ value: m.id, label: `${m.code} · ${m.name} (${tr('Stock', '库存')} ${m.stockQty})` }))} />
          </Form.Item>
          <Form.Item name="customerId" label={tr('Customer', '计费客户')} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={customers.map((c) => ({ value: c.id, label: formatCustomerLabel(c) }))} />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="qty" label={tr('Qty', '消耗数量')} rules={[{ required: true }]}><InputNumber min={1} className="w-full" /></Form.Item>
            <Form.Item name="orderNo" label={tr('Ref Order No', '关联单号（可选）')}><Input /></Form.Item>
          </div>
        </Form>
      </Modal>

      <Modal
        open={cartOpen}
        title={tr('Add Pick Cart', '新增拣货车')}
        onCancel={() => setCartOpen(false)}
        onOk={handleCreateCart}
      >
        <Form form={cartForm} layout="vertical" initialValues={{ slotCount: 12 }}>
          <Form.Item name="code" label={tr('Cart Code', '车号')} rules={[{ required: true }]}><Input placeholder="CART-01" /></Form.Item>
          <Form.Item name="name" label={tr('Name', '名称')} rules={[{ required: true }]}><Input placeholder={tr('12-Slot Multi-Order Wave Pick Cart', '12格口多品波次拣货车')} /></Form.Item>
          <Form.Item name="slotCount" label={tr('Slots', '格口数')}><InputNumber min={1} className="w-full" /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default SuppliesPage;
