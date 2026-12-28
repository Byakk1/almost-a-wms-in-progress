import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, Modal, Select, Space, Switch, Table, Tabs, Tag } from 'antd';
import { V4Card, V4PageHeader, IconPlus, IconRefresh } from '../../../components/v4';
import { useI18n } from '../../../i18n';
import { formatCustomerLabel } from '../../../utils/customerLabel';
import { useCan } from '../../../router/permissions';
import request from '../../../utils/request';
import { message, modal } from '../../../utils/feedback';

interface CarrierAccountRow {
  id: string;
  code: string;
  name: string;
  adapterType: 'SANDBOX' | 'SHIPPO' | 'EASYPOST' | 'UNIUNI' | 'GOFO' | 'AUSTRALIA_POST' | 'ROYAL_MAIL';
  ownerType: 'WAREHOUSE' | 'CUSTOMER';
  warehouseId?: string | null;
  warehouseCode?: string | null;
  warehouseName?: string | null;
  customerId?: string | null;
  customerCode?: string | null;
  customerName?: string | null;
  carrierCode: string;
  tokenHint?: string | null;
  externalAccountId?: string | null;
  apiBaseUrl?: string | null;
  labelFormat: 'ZPL' | 'PDF';
  isDefault: boolean;
  isActive: boolean;
}

interface ProviderRow {
  id: string;
  code: string;
  name: string;
  adapterType: string;
  apiBaseUrl?: string | null;
  returnAddressJson?: string | null;
  isActive: boolean;
  _count?: { products: number };
}

interface ProductRow {
  id: string;
  providerId: string;
  code: string;
  name: string;
  countryScope?: string | null;
  maxWeightKg?: number | string | null;
  maxLengthCm?: number | string | null;
  labelTemplateZpl?: string | null;
  isActive: boolean;
  provider?: { id: string; code: string; name: string };
}

const LogisticsCarriers: React.FC = () => {
  const { tr } = useI18n();
  const canWrite = useCan('logistics.write');

  const [providers, setProviders] = useState<ProviderRow[]>([]);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [accounts, setAccounts] = useState<CarrierAccountRow[]>([]);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [customers, setCustomers] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [provModalOpen, setProvModalOpen] = useState(false);
  const [prodModalOpen, setProdModalOpen] = useState(false);
  const [accModalOpen, setAccModalOpen] = useState(false);
  const [editingProv, setEditingProv] = useState<ProviderRow | null>(null);
  const [editingProd, setEditingProd] = useState<ProductRow | null>(null);
  const [editingAcc, setEditingAcc] = useState<CarrierAccountRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [provForm] = Form.useForm();
  const [prodForm] = Form.useForm();
  const [accForm] = Form.useForm();
  const accOwnerType = Form.useWatch('ownerType', accForm);
  const accAdapterType = Form.useWatch('adapterType', accForm);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [p1, p2, a1, whRes, custRes] = await Promise.all([
        request.get('/logistics/providers', { params: { includeInactive: 'true' } }),
        request.get('/logistics/products', { params: { includeInactive: 'true' } }),
        request.get('/carriers/accounts', { params: { includeInactive: 'true' } }).catch(() => ({ data: [] })),
        request.get('/warehouses').catch(() => ({ data: [] })),
        request.get('/customers', { params: { pageSize: 200 } }).catch(() => ({ data: [] })),
      ]);
      setProviders(Array.isArray((p1 as any)?.data) ? (p1 as any).data : []);
      setProducts(Array.isArray((p2 as any)?.data) ? (p2 as any).data : []);
      setAccounts(Array.isArray((a1 as any)?.data) ? (a1 as any).data : []);
      setWarehouses(Array.isArray((whRes as any)?.data) ? (whRes as any).data : []);
      setCustomers(Array.isArray((custRes as any)?.data) ? (custRes as any).data : []);
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleSaveProvider = async () => {
    const values = await provForm.validateFields();
    setSaving(true);
    try {
      if (editingProv) {
        await request.put(`/logistics/providers/${editingProv.id}`, values);
        message.success(tr('Carrier provider updated', '服务商配置已更新'));
      } else {
        await request.post('/logistics/providers', values);
        message.success(tr('Carrier provider created', '服务商已创建'));
      }
      setProvModalOpen(false);
      await loadAll();
    } catch {
      // handled by interceptor
    } finally {
      setSaving(false);
    }
  };

  const handleSaveProduct = async () => {
    const values = await prodForm.validateFields();
    setSaving(true);
    try {
      if (editingProd) {
        await request.put(`/logistics/products/${editingProd.id}`, values);
        message.success(tr('Logistics product updated', '物流产品已更新'));
      } else {
        await request.post('/logistics/products', values);
        message.success(tr('Logistics product created', '物流产品已创建'));
      }
      setProdModalOpen(false);
      await loadAll();
    } catch {
      // handled by interceptor
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAccount = async () => {
    const values = await accForm.validateFields();
    setSaving(true);
    try {
      const payload = {
        ...values,
        warehouseId: values.warehouseId || null,
        customerId: values.ownerType === 'CUSTOMER' ? values.customerId || null : null,
        apiToken: values.apiToken?.trim() || undefined,
      };
      if (editingAcc) {
        await request.put(`/carriers/accounts/${editingAcc.id}`, payload);
        message.success(tr('Carrier account updated', '打单账号已更新'));
      } else {
        await request.post('/carriers/accounts', payload);
        message.success(tr('Carrier account created', '打单账号已创建'));
      }
      setAccModalOpen(false);
      await loadAll();
    } catch {
      // handled by interceptor
    } finally {
      setSaving(false);
    }
  };

  const handleTestAccount = async (r: CarrierAccountRow) => {
    const res: any = await request.post(`/carriers/accounts/${r.id}/test-connection`);
    const d = res?.data;
    if (d?.ok) {
      message.success(
        tr(
          `[${d.mode}] ${d.message} (${d.latencyMs ?? 0}ms)`,
          `[${d.mode}] 承运商账号连通校验通过：${d.message}（${d.latencyMs ?? 0}ms）`,
        ),
      );
    } else {
      message.error(tr('Carrier account connection test failed', '承运商账号连通校验失败'));
    }
  };

  const handleDeleteAccount = (r: CarrierAccountRow) => {
    modal.confirm({
      title: tr(`Delete carrier account "${r.code}"?`, `确认删除打单账号「${r.code}」？`),
      okText: tr('Delete', '删除'),
      cancelText: tr('Cancel', '取消'),
      okButtonProps: { danger: true },
      onOk: async () => {
        await request.delete(`/carriers/accounts/${r.id}`);
        message.success(tr('Carrier account deleted', '打单账号已删除'));
        await loadAll();
      },
    });
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Carrier Providers & Logistics Products', '服务商与物流产品配置')}
        subtitle={tr(
          'Manage multi-country carriers, return addresses, shipping channels, limits & ZPL label templates',
          '维护多国承运服务商、回邮地址、物流渠道产品、重量尺寸限值及热敏标签模板',
        )}
        extra={
          <button type="button" onClick={loadAll} disabled={loading} className="v4-btn-ghost">
            <IconRefresh className={loading ? 'animate-spin' : ''} />
            <span>{tr('Refresh', '刷新')}</span>
          </button>
        }
      />

      <V4Card>
        <Tabs
          items={[
            {
              key: 'providers',
              label: tr('Carrier Providers & Return Address', '服务商管理与回邮地址'),
              children: (
                <div className="space-y-3">
                  {canWrite && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingProv(null);
                          provForm.resetFields();
                          provForm.setFieldsValue({ adapterType: 'SANDBOX', isActive: true });
                          setProvModalOpen(true);
                        }}
                        className="v4-btn-primary"
                      >
                        <IconPlus />
                        <span>{tr('New Provider', '新增服务商')}</span>
                      </button>
                    </div>
                  )}
                  <Table
                    rowKey="id"
                    size="small"
                    loading={loading}
                    dataSource={providers}
                    pagination={false}
                    columns={[
                      { title: tr('Code', '编码'), dataIndex: 'code', render: (v: string) => <span className="font-mono font-bold">{v}</span> },
                      { title: tr('Name', '服务商名称'), dataIndex: 'name' },
                      { title: tr('Adapter', '适配器'), dataIndex: 'adapterType', render: (v: string) => <Tag color="blue">{v}</Tag> },
                      { title: tr('Products', '渠道数'), render: (_: unknown, r: ProviderRow) => r._count?.products ?? 0 },
                      { title: tr('Return Address', '回邮地址'), dataIndex: 'returnAddressJson', ellipsis: true, render: (v?: string) => v || '—' },
                      { title: tr('Status', '状态'), dataIndex: 'isActive', render: (v: boolean) => <Tag color={v ? 'green' : 'default'}>{v ? 'ACTIVE' : 'OFF'}</Tag> },
                      ...(canWrite
                        ? [
                            {
                              title: tr('Action', '操作'),
                              render: (_: unknown, r: ProviderRow) => (
                                <Button
                                  size="small"
                                  onClick={() => {
                                    setEditingProv(r);
                                    provForm.setFieldsValue(r);
                                    setProvModalOpen(true);
                                  }}
                                >
                                  {tr('Edit', '编辑')}
                                </Button>
                              ),
                            },
                          ]
                        : []),
                    ]}
                  />
                </div>
              ),
            },
            {
              key: 'products',
              label: tr('Logistics Products & Label Templates', '物流产品与标签模板'),
              children: (
                <div className="space-y-3">
                  {canWrite && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingProd(null);
                          prodForm.resetFields();
                          prodForm.setFieldsValue({ isActive: true });
                          setProdModalOpen(true);
                        }}
                        className="v4-btn-primary"
                      >
                        <IconPlus />
                        <span>{tr('New Logistics Product', '新增物流产品')}</span>
                      </button>
                    </div>
                  )}
                  <Table
                    rowKey="id"
                    size="small"
                    loading={loading}
                    dataSource={products}
                    pagination={{ pageSize: 20 }}
                    columns={[
                      { title: tr('Code', '产品代码'), dataIndex: 'code', render: (v: string) => <span className="font-mono font-bold">{v}</span> },
                      { title: tr('Name', '产品名称'), dataIndex: 'name' },
                      { title: tr('Provider', '服务商'), render: (_: unknown, r: ProductRow) => r.provider?.name || '—' },
                      { title: tr('Countries', '覆盖国家'), dataIndex: 'countryScope', render: (v?: string) => v || 'GLOBAL' },
                      { title: tr('Max Weight (kg)', '限重(kg)'), dataIndex: 'maxWeightKg', render: (v?: unknown) => (v != null ? String(v) : '—') },
                      { title: tr('Max Len (cm)', '限长(cm)'), dataIndex: 'maxLengthCm', render: (v?: unknown) => (v != null ? String(v) : '—') },
                      { title: tr('ZPL Template', '标签模板'), dataIndex: 'labelTemplateZpl', render: (v?: string) => (v ? <Tag color="green">ZPL</Tag> : 'Default') },
                      { title: tr('Status', '状态'), dataIndex: 'isActive', render: (v: boolean) => <Tag color={v ? 'green' : 'default'}>{v ? 'ACTIVE' : 'OFF'}</Tag> },
                      ...(canWrite
                        ? [
                            {
                              title: tr('Action', '操作'),
                              render: (_: unknown, r: ProductRow) => (
                                <Button
                                  size="small"
                                  onClick={() => {
                                    setEditingProd(r);
                                    prodForm.setFieldsValue({
                                      ...r,
                                      maxWeightKg: r.maxWeightKg != null ? Number(r.maxWeightKg) : undefined,
                                      maxLengthCm: r.maxLengthCm != null ? Number(r.maxLengthCm) : undefined,
                                    });
                                    setProdModalOpen(true);
                                  }}
                                >
                                  {tr('Edit', '编辑')}
                                </Button>
                              ),
                            },
                          ]
                        : []),
                    ]}
                  />
                </div>
              ),
            },
            {
              key: 'accounts',
              label: tr(`Carrier Accounts (${accounts.length})`, `聚合打单账号池 (${accounts.length})`),
              children: (
                <div className="space-y-3">
                  {canWrite && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingAcc(null);
                          accForm.resetFields();
                          accForm.setFieldsValue({
                            adapterType: 'SANDBOX',
                            ownerType: 'WAREHOUSE',
                            carrierCode: 'ALL',
                            labelFormat: 'ZPL',
                            isDefault: false,
                            isActive: true,
                          });
                          setAccModalOpen(true);
                        }}
                        className="v4-btn-primary"
                      >
                        <IconPlus />
                        <span>{tr('New Carrier Account', '新增打单账号')}</span>
                      </button>
                    </div>
                  )}
                  <Table
                    rowKey="id"
                    size="small"
                    loading={loading}
                    dataSource={accounts}
                    pagination={false}
                    columns={[
                      { title: tr('Code', '账号编码'), dataIndex: 'code', render: (v: string) => <span className="font-mono font-bold">{v}</span> },
                      { title: tr('Name', '账号名称'), dataIndex: 'name' },
                      {
                        title: tr('Adapter', '聚合平台'),
                        dataIndex: 'adapterType',
                        render: (v: string) => (
                          <Tag color={v === 'SHIPPO' ? 'purple' : v === 'EASYPOST' ? 'cyan' : 'blue'}>{v}</Tag>
                        ),
                      },
                      {
                        title: tr('Owner Mode', '归属模式'),
                        dataIndex: 'ownerType',
                        render: (v: string, r: CarrierAccountRow) =>
                          v === 'CUSTOMER' ? (
                            <Tag color="gold">
                              {tr('BYOA Customer', '货主自有')} · {r.customerCode || r.customerName || '—'}
                            </Tag>
                          ) : (
                            <Tag color="green">{tr('Warehouse', '仓主账号')}</Tag>
                          ),
                      },
                      { title: tr('Warehouse', '仓库'), render: (_: unknown, r: CarrierAccountRow) => r.warehouseCode || tr('All', '全仓') },
                      { title: tr('Carrier', '渠道范围'), dataIndex: 'carrierCode', render: (v: string) => <span className="font-mono">{v}</span> },
                      { title: tr('Format', '面单'), dataIndex: 'labelFormat', render: (v: string) => <Tag>{v}</Tag> },
                      { title: tr('Token', '密钥凭证'), dataIndex: 'tokenHint', render: (v?: string | null) => (v ? <span className="font-mono text-[12px]">{v}</span> : '—') },
                      {
                        title: tr('Status', '状态'),
                        render: (_: unknown, r: CarrierAccountRow) => (
                          <Space size={4}>
                            <Tag color={r.isActive ? 'green' : 'default'}>{r.isActive ? 'ACTIVE' : 'OFF'}</Tag>
                            {r.isDefault && <Tag color="blue">{tr('Default', '默认')}</Tag>}
                          </Space>
                        ),
                      },
                      ...(canWrite
                        ? [
                            {
                              title: tr('Action', '操作'),
                              render: (_: unknown, r: CarrierAccountRow) => (
                                <Space size={4}>
                                  <Button size="small" onClick={() => void handleTestAccount(r)}>
                                    {tr('Test', '测试')}
                                  </Button>
                                  <Button
                                    size="small"
                                    onClick={() => {
                                      setEditingAcc(r);
                                      accForm.resetFields();
                                      accForm.setFieldsValue({
                                        code: r.code,
                                        name: r.name,
                                        adapterType: r.adapterType,
                                        ownerType: r.ownerType,
                                        warehouseId: r.warehouseId || undefined,
                                        customerId: r.customerId || undefined,
                                        carrierCode: r.carrierCode,
                                        externalAccountId: r.externalAccountId || undefined,
                                        apiBaseUrl: r.apiBaseUrl || undefined,
                                        labelFormat: r.labelFormat,
                                        isDefault: r.isDefault,
                                        isActive: r.isActive,
                                      });
                                      setAccModalOpen(true);
                                    }}
                                  >
                                    {tr('Edit', '编辑')}
                                  </Button>
                                  <Button size="small" danger onClick={() => handleDeleteAccount(r)}>
                                    {tr('Delete', '删除')}
                                  </Button>
                                </Space>
                              ),
                            },
                          ]
                        : []),
                    ]}
                  />
                </div>
              ),
            },
          ]}
        />
      </V4Card>

      <Modal
        open={provModalOpen}
        title={editingProv ? tr('Edit Provider', '编辑服务商') : tr('New Carrier Provider', '新增服务商')}
        onCancel={() => setProvModalOpen(false)}
        onOk={handleSaveProvider}
        confirmLoading={saving}
      >
        <Form form={provForm} layout="vertical">
          <Space className="w-full" direction="vertical" size={0}>
            <Form.Item name="code" label={tr('Provider Code', '服务商编码')} rules={[{ required: true }]}>
              <Input disabled={Boolean(editingProv)} placeholder="CANADA_POST / USPS / UPS / ROYAL_MAIL" />
            </Form.Item>
            <Form.Item name="name" label={tr('Provider Name', '服务商名称')} rules={[{ required: true }]}>
              <Input placeholder="Canada Post / USPS" />
            </Form.Item>
            <Form.Item name="adapterType" label={tr('Adapter Type', '适配器类型')}>
              <Select
                options={[
                  { value: 'SANDBOX', label: 'Built-in Sandbox Adapter' },
                  { value: 'CUSTOM_WEBHOOK', label: 'Custom Webhook / API Adapter' },
                ]}
              />
            </Form.Item>
            <Form.Item name="apiBaseUrl" label={tr('API Base URL (optional)', '接口地址（可选）')}>
              <Input placeholder="https://api.carrier.example/v1" />
            </Form.Item>
            <Form.Item name="returnAddressJson" label={tr('Return Address (text / JSON)', '回邮地址配置')}>
              <Input.TextArea rows={2} placeholder="100 Logistics Way, Toronto, ON M5V 2T6, CA" />
            </Form.Item>
            {editingProv && (
              <Form.Item name="isActive" label={tr('Active', '启用')} valuePropName="checked">
                <Switch />
              </Form.Item>
            )}
          </Space>
        </Form>
      </Modal>

      <Modal
        open={prodModalOpen}
        title={editingProd ? tr('Edit Logistics Product', '编辑物流产品') : tr('New Logistics Product', '新增物流产品')}
        onCancel={() => setProdModalOpen(false)}
        onOk={handleSaveProduct}
        confirmLoading={saving}
      >
        <Form form={prodForm} layout="vertical">
          <Form.Item name="providerId" label={tr('Carrier Provider', '所属服务商')} rules={[{ required: true }]}>
            <Select
              disabled={Boolean(editingProd)}
              options={providers.map((p) => ({ value: p.id, label: `${p.code} · ${p.name}` }))}
            />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="code" label={tr('Product Code', '产品编码')} rules={[{ required: true }]}>
              <Input disabled={Boolean(editingProd)} placeholder="CP_EXPEDITED" />
            </Form.Item>
            <Form.Item name="name" label={tr('Product Name', '产品名称')} rules={[{ required: true }]}>
              <Input placeholder="Canada Post Expedited" />
            </Form.Item>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Form.Item name="countryScope" label={tr('Countries', '支持国家')}>
              <Input placeholder="CA,US,UK" />
            </Form.Item>
            <Form.Item name="maxWeightKg" label={tr('Max Wt (kg)', '限重(kg)')}>
              <InputNumber min={0} className="w-full" />
            </Form.Item>
            <Form.Item name="maxLengthCm" label={tr('Max Len (cm)', '限长(cm)')}>
              <InputNumber min={0} className="w-full" />
            </Form.Item>
          </div>
          <Form.Item name="labelTemplateZpl" label={tr('Custom ZPL Template (optional)', '自定义 ZPL 标签模板（可选）')}>
            <Input.TextArea rows={3} placeholder="^XA ... ^XZ" className="font-mono text-[12px]" />
          </Form.Item>
          {editingProd && (
            <Form.Item name="isActive" label={tr('Active', '启用')} valuePropName="checked">
              <Switch />
            </Form.Item>
          )}
        </Form>
      </Modal>

      <Modal
        open={accModalOpen}
        title={editingAcc ? tr('Edit Carrier Account', '编辑聚合打单账号') : tr('New Carrier Account', '新增聚合打单账号')}
        onCancel={() => setAccModalOpen(false)}
        onOk={handleSaveAccount}
        confirmLoading={saving}
        width={600}
      >
        <Form form={accForm} layout="vertical">
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="code" label={tr('Account Code', '账号编码')} rules={[{ required: true }]}>
              <Input disabled={Boolean(editingAcc)} placeholder="SHIPPO_US_MAIN" />
            </Form.Item>
            <Form.Item name="name" label={tr('Account Name', '账号名称')} rules={[{ required: true }]}>
              <Input placeholder={tr('Shippo US Primary', 'Shippo 美西主账号')} />
            </Form.Item>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Form.Item name="adapterType" label={tr('Adapter', '聚合平台')} rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'SANDBOX', label: tr('SANDBOX (Offline Simulator)', 'SANDBOX (离线模拟)') },
                  { value: 'SHIPPO', label: 'SHIPPO (REST v1)' },
                  { value: 'EASYPOST', label: 'EASYPOST (REST v2)' },
                  { value: 'UNIUNI', label: tr('UNIUNI (US/CA Last-Mile · SDK)', 'UNIUNI（美加区域尾程 · SDK）') },
                  { value: 'GOFO', label: tr('GOFO Express (US Last-Mile · SDK)', 'GoFo Express（美国尾程 · SDK）') },
                  { value: 'AUSTRALIA_POST', label: tr('Australia Post eParcel (AU · SDK)', '澳大利亚邮政 eParcel（AU · SDK）') },
                  { value: 'ROYAL_MAIL', label: tr('Royal Mail Click & Drop (UK · SDK)', '英国皇家邮政 Royal Mail（UK · SDK）') },
                ]}
              />
            </Form.Item>
            <Form.Item name="ownerType" label={tr('Owner Mode', '归属模式')} rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'WAREHOUSE', label: tr('WAREHOUSE (Bill Freight)', '仓主账号（计收运费）') },
                  { value: 'CUSTOMER', label: tr('CUSTOMER (BYOA · Ops Only)', '货主自有（免运费仅收操作费）') },
                ]}
              />
            </Form.Item>
            <Form.Item name="labelFormat" label={tr('Label Format', '面单格式')} rules={[{ required: true }]}>
              <Select options={[{ value: 'ZPL', label: 'ZPL (4x6)' }, { value: 'PDF', label: 'PDF (4x6)' }]} />
            </Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="warehouseId" label={tr('Warehouse Scope (optional)', '适用仓库（留空=全仓）')}>
              <Select
                allowClear
                placeholder={tr('All warehouses', '全仓通用')}
                options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
              />
            </Form.Item>
            <Form.Item name="carrierCode" label={tr('Carrier Filter', '承运商过滤（ALL=不限）')}>
              <Input placeholder="ALL / UPS / USPS / FEDEX" />
            </Form.Item>
          </div>
          {accOwnerType === 'CUSTOMER' && (
            <Form.Item
              name="customerId"
              label={tr('Bound Customer (Required for BYOA)', '绑定货主（BYOA 必填）')}
              rules={[{ required: true, message: tr('Please select customer', '请选择绑定货主') }]}
            >
              <Select
                showSearch
                optionFilterProp="label"
                options={customers.map((c) => ({ value: c.id, label: formatCustomerLabel(c) }))}
              />
            </Form.Item>
          )}
          <Form.Item
            name="apiToken"
            label={
              editingAcc
                ? tr('API Token (leave blank to keep existing encrypted token)', 'API Token（留空保持原加密密钥不变）')
                : tr('API Token (AES-256-GCM encrypted; use sandbox:demo for SDK simulation)', 'API Token（AES-256-GCM 加密入库；SDK 沙箱可填 sandbox:demo）')
            }
            rules={
              !editingAcc && accAdapterType && accAdapterType !== 'SANDBOX'
                ? [{ required: true, message: tr('Live or SDK adapter requires API token (or sandbox:demo)', '请填写 API Token（沙箱联调填 sandbox:demo）') }]
                : []
            }
          >
            <Input.Password placeholder="shippo_live_... / EZAK... / sandbox:uni" />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="externalAccountId" label={tr('External Carrier Account ID (optional)', '聚合平台子账号 ID（可选）')}>
              <Input placeholder="ca_xxxx / object_id" />
            </Form.Item>
            <Form.Item name="apiBaseUrl" label={tr('Custom API Base URL (optional)', '自定义网关地址（可选）')}>
              <Input placeholder="https://api.goshippo.com" />
            </Form.Item>
          </div>
          <div className="flex gap-6">
            <Form.Item name="isDefault" label={tr('Default Account', '设为默认')} valuePropName="checked">
              <Switch />
            </Form.Item>
            {editingAcc && (
              <Form.Item name="isActive" label={tr('Active', '启用')} valuePropName="checked">
                <Switch />
              </Form.Item>
            )}
          </div>
        </Form>
      </Modal>
    </div>
  );
};

export default LogisticsCarriers;
