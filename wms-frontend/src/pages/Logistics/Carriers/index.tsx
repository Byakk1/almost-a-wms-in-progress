import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, Modal, Select, Space, Switch, Table, Tabs, Tag } from 'antd';
import { V4Card, V4PageHeader, IconPlus, IconRefresh } from '../../../components/v4';
import { useI18n } from '../../../i18n';
import { useCan } from '../../../router/permissions';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';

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
  const [loading, setLoading] = useState(false);
  const [provModalOpen, setProvModalOpen] = useState(false);
  const [prodModalOpen, setProdModalOpen] = useState(false);
  const [editingProv, setEditingProv] = useState<ProviderRow | null>(null);
  const [editingProd, setEditingProd] = useState<ProductRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [provForm] = Form.useForm();
  const [prodForm] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [p1, p2] = await Promise.all([
        request.get('/logistics/providers', { params: { includeInactive: 'true' } }),
        request.get('/logistics/products', { params: { includeInactive: 'true' } }),
      ]);
      setProviders(Array.isArray((p1 as any)?.data) ? (p1 as any).data : []);
      setProducts(Array.isArray((p2 as any)?.data) ? (p2 as any).data : []);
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
    </div>
  );
};

export default LogisticsCarriers;
