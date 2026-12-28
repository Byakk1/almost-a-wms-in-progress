import React, { useCallback, useEffect, useState } from 'react';
import { Alert, DatePicker, Form, Input, Modal, Select, Typography } from 'antd';
import request from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message, modal } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { formatCustomerLabel } from '../../../utils/customerLabel';
import {
  IconPlus,
  IconRefresh,
  V4Card,
  V4DataTable,
  V4PageHeader,
  V4StatusPill,
  type V4Column,
  type V4RowActionItem,
} from '../../../components/v4';

interface ApiKeyRow {
  id: string;
  name: string;
  keyPrefix: string;
  role: string;
  warehouseId?: string | null;
  warehouseCode?: string | null;
  warehouseName?: string | null;
  customerId?: string | null;
  customerCode?: string | null;
  customerName?: string | null;
  isActive: boolean;
  expiresAt?: string | null;
  lastUsedAt?: string | null;
  createdBy?: string | null;
  createdAt: string;
}

const fmtDate = (v?: string | null) => (v ? v.replace('T', ' ').slice(0, 19) : '—');

const ApiKeysManage: React.FC = () => {
  const { tr } = useI18n();
  const canManage = useCan('apiKey.manage');

  const [rows, setRows] = useState<ApiKeyRow[]>([]);
  const [loading, setLoading] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form] = Form.useForm();
  const selectedRole = Form.useWatch('role', form);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [customers, setCustomers] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);

  const roleOptions = [
    { value: 'OPERATOR', label: tr('OPERATOR (Warehouse Operator)', 'OPERATOR（仓库操作员）') },
    { value: 'CUSTOMER_SERVICE', label: tr('CUSTOMER_SERVICE (CS / Order Import)', 'CUSTOMER_SERVICE（客服 / 建单导入）') },
    { value: 'WAREHOUSE_ADMIN', label: tr('WAREHOUSE_ADMIN (Warehouse Admin)', 'WAREHOUSE_ADMIN（仓库管理员）') },
    { value: 'FINANCE', label: tr('FINANCE (Finance)', 'FINANCE（财务）') },
    { value: 'CUSTOMER', label: tr('CUSTOMER (Tenant Portal Open API)', 'CUSTOMER（货主开放 API · ck_cust_）') },
    { value: 'SUPER_ADMIN', label: tr('SUPER_ADMIN (Super Admin)', 'SUPER_ADMIN（超级管理员）') },
  ];

  const fetchKeys = useCallback(async () => {
    setLoading(true);
    try {
      const res: any = await request.get('/api-keys');
      setRows(res?.data ?? []);
    } catch {
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchKeys();
  }, [fetchKeys]);

  useEffect(() => {
    if (createOpen) {
      form.resetFields();
    }
  }, [createOpen, form]);

  const openCreate = async () => {
    setCreateOpen(true);
    try {
      const [whRes, custRes]: any[] = await Promise.all([
        request.get('/warehouses'),
        request.get('/customers', { params: { pageSize: 200 } }).catch(() => ({ data: [] })),
      ]);
      setWarehouses((whRes?.data ?? []).filter((w: any) => w.isActive !== false));
      setCustomers(Array.isArray(custRes?.data) ? custRes.data : []);
    } catch {
      // handled by interceptor
    }
  };

  const submitCreate = async () => {
    try {
      const vals = await form.validateFields();
      setCreating(true);
      const res: any = await request.post('/api-keys', {
        name: vals.name,
        role: vals.role,
        warehouseId: vals.warehouseId || undefined,
        customerId: vals.role === 'CUSTOMER' ? vals.customerId || undefined : undefined,
        expiresAt: vals.expiresAt ? vals.expiresAt.toISOString() : undefined,
      });
      setCreateOpen(false);
      setRevealedKey(res?.data?.apiKey ?? null);
      message.success(
        tr(
          'API Key created — copy and store the plaintext secret immediately',
          'API Key 创建成功，请立即复制保存明文密钥',
        ),
      );
      void fetchKeys();
    } catch (err: any) {
      if (err?.errorFields) return;
    } finally {
      setCreating(false);
    }
  };

  const toggleActive = async (row: ApiKeyRow) => {
    const endpoint = row.isActive ? `/api-keys/${row.id}/revoke` : `/api-keys/${row.id}/reactivate`;
    await request.post(endpoint);
    message.success(row.isActive ? tr('API Key revoked', '已停用 API Key') : tr('API Key reactivated', '已重新启用 API Key'));
    void fetchKeys();
  };

  const removeKey = async (id: string) => {
    await request.delete(`/api-keys/${id}`);
    message.success(tr('API Key deleted', 'API Key 已删除'));
    void fetchKeys();
  };

  const columns: V4Column<ApiKeyRow>[] = [
    { key: 'name', title: tr('Key Name', '密钥名称'), dataIndex: 'name', width: 185 },
    {
      key: 'keyPrefix',
      title: tr('Prefix', '前缀'),
      width: 175,
      render: (r) => (
        <code className="v4-mono rounded-[8px] border border-v4-border bg-v4-elevated px-2 py-0.5 text-[12px] text-v4-ink">
          {r.keyPrefix}...
        </code>
      ),
    },
    {
      key: 'role',
      title: tr('Bound Role', '绑定角色'),
      width: 165,
      render: (r) => <V4StatusPill label={<span className="v4-mono">{r.role}</span>} tone="primary" showDot={false} />,
    },
    {
      key: 'warehouse',
      title: tr('Warehouse Scope', '作用域仓库'),
      width: 150,
      render: (r) =>
        r.warehouseCode ? (
          <span>
            <span className="v4-mono text-[12px] text-v4-muted">{r.warehouseCode}</span> ({r.warehouseName ?? ''})
          </span>
        ) : (
          <V4StatusPill label={tr('All Warehouses', '全仓')} tone="neutral" showDot={false} />
        ),
    },
    {
      key: 'customer',
      title: tr('Tenant Customer', '归属货主'),
      width: 165,
      render: (r) =>
        r.customerCode ? (
          <span>
            <span className="v4-mono text-[12px] text-v4-muted">{r.customerCode}</span> ({r.customerName ?? ''})
          </span>
        ) : (
          <span className="text-[12px] text-v4-muted">—</span>
        ),
    },
    {
      key: 'isActive',
      title: tr('Status', '状态'),
      width: 110,
      render: (r) => (
        <V4StatusPill
          label={r.isActive ? tr('Active', '启用中') : tr('Revoked', '已停用')}
          tone={r.isActive ? 'green' : 'neutral'}
        />
      ),
    },
    { key: 'lastUsedAt', title: tr('Last Used', '最近使用'), width: 165, mono: true, render: (r) => fmtDate(r.lastUsedAt) },
    { key: 'expiresAt', title: tr('Expires At', '过期时间'), width: 165, mono: true, render: (r) => fmtDate(r.expiresAt) },
    { key: 'createdAt', title: tr('Created At', '创建时间'), width: 165, mono: true, render: (r) => fmtDate(r.createdAt) },
  ];

  const getRowActions = (r: ApiKeyRow): V4RowActionItem[] => {
    if (!canManage) return [];
    return [
      {
        key: 'toggle',
        label: r.isActive ? tr('Revoke', '停用') : tr('Reactivate', '启用'),
        danger: r.isActive,
        onClick: () =>
          modal.confirm({
            title: r.isActive
              ? tr(`Revoke key "${r.name}"?`, `确认停用密钥 ${r.name}？停用后立即失效`)
              : tr(`Reactivate key "${r.name}"?`, `确认恢复启用密钥 ${r.name}？`),
            okText: tr('Confirm', '确认'),
            cancelText: tr('Cancel', '取消'),
            okButtonProps: r.isActive ? { danger: true } : undefined,
            onOk: () => toggleActive(r),
          }),
      },
      {
        key: 'del',
        label: tr('Delete', '删除'),
        danger: true,
        onClick: () =>
          modal.confirm({
            title: tr(`Permanently delete key "${r.name}"?`, `确认永久删除密钥 ${r.name}？`),
            okText: tr('Delete', '确认删除'),
            cancelText: tr('Cancel', '取消'),
            okButtonProps: { danger: true },
            onOk: () => removeKey(r.id),
          }),
      },
    ];
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('API Keys', 'API 密钥管理')}
        subtitle={tr(
          'Issue machine identity keys for external ERP/OMS integrations and automation scripts (X-API-Key header; plaintext shown once)',
          '为外部 ERP/OMS 与自动化脚本签发机器身份密钥（请求头 X-API-Key，密钥仅创建时显示一次）',
        )}
        extra={
          <>
            <button
              type="button"
              onClick={() => void fetchKeys()}
              className="v4-btn-ghost"
            >
              <IconRefresh className={loading ? 'animate-spin' : ''} />
              <span>{tr('Refresh', '刷新')}</span>
            </button>
            {canManage && (
              <button type="button" onClick={openCreate} className="v4-btn-primary">
                <IconPlus />
                <span>{tr('New API Key', '新建 API Key')}</span>
              </button>
            )}
          </>
        }
      />

      {revealedKey && (
        <Alert
          type="warning"
          showIcon
          closable
          onClose={() => setRevealedKey(null)}
          message={tr(
            'New API Key created (plaintext cannot be viewed again after closing)',
            '新 API Key 已生成（关闭此提示后将无法再次查看明文）',
          )}
          description={
            <div className="mt-2">
              <Typography.Paragraph copyable={{ text: revealedKey }} className="mb-1 v4-mono text-sm">
                {revealedKey}
              </Typography.Paragraph>
              <span className="text-[12px] text-v4-muted">
                {tr('Pass header ', '请使用请求头 ')}
                <code className="v4-mono text-v4-ink">X-API-Key: {revealedKey}</code>
                {tr(' when calling backend APIs.', ' 调用后端 API。')}
              </span>
            </div>
          }
        />
      )}

      <V4Card
        title={tr('Machine Identity Keys', '机器身份密钥列表')}
        subtitle={tr(`${rows.length} keys configured`, `共 ${rows.length} 个密钥`)}
      >
        <V4DataTable<ApiKeyRow>
          columns={columns}
          dataSource={rows}
          rowKey="id"
          loading={loading}
          pagination={false}
          rowActions={canManage ? getRowActions : undefined}
        />
      </V4Card>

      <Modal
        title={tr('New API Key', '新建 API Key')}
        open={createOpen}
        onOk={submitCreate}
        confirmLoading={creating}
        onCancel={() => setCreateOpen(false)}
        okText={tr('Create', '创建')}
        cancelText={tr('Cancel', '取消')}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" initialValues={{ role: 'OPERATOR' }}>
          <Form.Item
            name="name"
            label={tr('Key Name', '密钥名称')}
            rules={[{ required: true, message: tr('Please enter purpose / integration name', '请输入用途/集成方名称') }]}
          >
            <Input placeholder={tr('e.g. OMS Batch Order Sync', '例如 OMS 批量导单同步')} maxLength={80} />
          </Form.Item>
          <Form.Item name="role" label={tr('Authorized Role', '授权角色')} rules={[{ required: true }]}>
            <Select options={roleOptions} />
          </Form.Item>
          {selectedRole === 'CUSTOMER' && (
            <Form.Item
              name="customerId"
              label={tr('Bound Tenant Customer (Required)', '绑定归属货主（必填 · 强隔离 /portal/*）')}
              rules={[{ required: true, message: tr('Please select bound customer', '请选择绑定的货主') }]}
            >
              <Select
                showSearch
                optionFilterProp="label"
                placeholder={tr('Select customer for ck_cust_* key', '选择此密钥所属货主')}
                options={customers.map((c) => ({ value: c.id, label: formatCustomerLabel(c) }))}
              />
            </Form.Item>
          )}
          <Form.Item
            name="warehouseId"
            label={tr('Bound Warehouse (blank = cross-warehouse per role)', '绑定仓库（留空则按角色跨仓）')}
          >
            <Select
              allowClear
              placeholder={tr('All warehouses (no restriction)', '不限仓库（全仓权限）')}
              options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
            />
          </Form.Item>
          <Form.Item
            name="expiresAt"
            label={tr('Expiration (optional — blank never expires)', '过期时间（选填，留空永不过期）')}
          >
            <DatePicker showTime style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default ApiKeysManage;
