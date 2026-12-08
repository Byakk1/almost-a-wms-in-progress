import React, { useEffect, useRef, useState } from 'react';
import { PageContainer, ProTable } from '@ant-design/pro-components';
import type { ActionType, ProColumns } from '@ant-design/pro-components';
import {
  Alert,
  Button,
  DatePicker,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import { KeyOutlined, PlusOutlined, StopOutlined, CheckCircleOutlined, DeleteOutlined } from '@ant-design/icons';
import request from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';

interface ApiKeyRow {
  id: string;
  name: string;
  keyPrefix: string;
  role: string;
  warehouseId?: string | null;
  warehouseCode?: string | null;
  warehouseName?: string | null;
  isActive: boolean;
  expiresAt?: string | null;
  lastUsedAt?: string | null;
  createdBy?: string | null;
  createdAt: string;
}

const ROLE_OPTIONS = [
  { value: 'OPERATOR', label: 'OPERATOR（仓库操作员）' },
  { value: 'CUSTOMER_SERVICE', label: 'CUSTOMER_SERVICE（客服 / 建单导入）' },
  { value: 'WAREHOUSE_ADMIN', label: 'WAREHOUSE_ADMIN（仓库管理员）' },
  { value: 'FINANCE', label: 'FINANCE（财务）' },
  { value: 'SUPER_ADMIN', label: 'SUPER_ADMIN（超级管理员）' },
];

const fmtDate = (v?: string | null) => (v ? v.replace('T', ' ').slice(0, 19) : '—');

const ApiKeysManage: React.FC = () => {
  const actionRef = useRef<ActionType>(null);
  const canManage = useCan('apiKey.manage');

  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form] = Form.useForm();
  const [warehouses, setWarehouses] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);

  const reload = () => actionRef.current?.reload();

  const fetchKeys = async () => {
    const res: any = await request.get('/api-keys');
    return {
      data: res?.data ?? [],
      success: true,
      total: (res?.data ?? []).length,
    };
  };

  useEffect(() => {
    if (createOpen) {
      form.resetFields();
    }
  }, [createOpen, form]);

  const openCreate = async () => {
    setCreateOpen(true);
    try {
      const res: any = await request.get('/warehouses');
      setWarehouses((res?.data ?? []).filter((w: any) => w.isActive !== false));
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
        expiresAt: vals.expiresAt ? vals.expiresAt.toISOString() : undefined,
      });
      setCreateOpen(false);
      setRevealedKey(res?.data?.apiKey ?? null);
      message.success('API Key 创建成功，请立即复制保存明文密钥');
      reload();
    } catch (err: any) {
      if (err?.errorFields) return;
    } finally {
      setCreating(false);
    }
  };

  const toggleActive = async (row: ApiKeyRow) => {
    const endpoint = row.isActive ? `/api-keys/${row.id}/revoke` : `/api-keys/${row.id}/reactivate`;
    await request.post(endpoint);
    message.success(row.isActive ? '已停用 API Key' : '已重新启用 API Key');
    reload();
  };

  const removeKey = async (id: string) => {
    await request.delete(`/api-keys/${id}`);
    message.success('API Key 已删除');
    reload();
  };

  const columns: ProColumns<ApiKeyRow>[] = [
    { title: '密钥名称', dataIndex: 'name', width: 170 },
    {
      title: '前缀',
      dataIndex: 'keyPrefix',
      width: 170,
      render: (v) => <code className="wms-mono text-xs bg-wms-sunken border border-wms-border text-wms-ink px-1.5 py-0.5 rounded-[4px]">{v as string}...</code>,
    },
    {
      title: '绑定角色',
      dataIndex: 'role',
      width: 150,
      render: (v) => <Tag color="blue">{v as string}</Tag>,
    },
    {
      title: '作用域仓库',
      dataIndex: 'warehouseCode',
      width: 130,
      render: (_, r) => (r.warehouseCode ? `${r.warehouseCode} (${r.warehouseName ?? ''})` : <Tag>全仓</Tag>),
    },
    {
      title: '状态',
      dataIndex: 'isActive',
      width: 90,
      render: (_, r) => (r.isActive ? <Tag color="success">启用中</Tag> : <Tag color="default">已停用</Tag>),
    },
    { title: '最近使用', dataIndex: 'lastUsedAt', width: 165, render: (_, r) => fmtDate(r.lastUsedAt) },
    { title: '过期时间', dataIndex: 'expiresAt', width: 165, render: (_, r) => fmtDate(r.expiresAt) },
    { title: '创建时间', dataIndex: 'createdAt', width: 165, render: (_, r) => fmtDate(r.createdAt) },
    {
      title: '操作',
      valueType: 'option',
      width: 160,
      fixed: 'right',
      render: (_, r) =>
        canManage
          ? [
              <Popconfirm
                key="toggle"
                title={r.isActive ? `确认停用密钥 ${r.name}？停用后立即失效` : `确认恢复启用密钥 ${r.name}？`}
                onConfirm={() => toggleActive(r)}
              >
                <a className={r.isActive ? 'console-danger-action' : 'console-primary-action'}>
                  {r.isActive ? <><StopOutlined className="mr-1" />停用</> : <><CheckCircleOutlined className="mr-1" />启用</>}
                </a>
              </Popconfirm>,
              <Popconfirm key="del" title={`确认永久删除密钥 ${r.name}？`} onConfirm={() => removeKey(r.id)}>
                <a className="console-danger-action"><DeleteOutlined className="mr-1" />删除</a>
              </Popconfirm>,
            ]
          : [],
    },
  ];

  return (
    <PageContainer header={{ title: 'API 密钥管理', subTitle: '为外部 ERP/OMS 与自动化脚本签发机器身份密钥（请求头 X-API-Key，密钥仅创建时显示一次）' }}>
      {revealedKey && (
        <Alert
          type="warning"
          showIcon
          closable
          onClose={() => setRevealedKey(null)}
          className="mb-4"
          message="新 API Key 已生成（关闭此提示后将无法再次查看明文）"
          description={
            <div className="mt-2">
              <Typography.Paragraph copyable={{ text: revealedKey }} className="mb-1 font-mono text-sm">
                {revealedKey}
              </Typography.Paragraph>
              <span className="text-xs text-wms-ink-secondary">请使用请求头 <code className="wms-mono">X-API-Key: {revealedKey}</code> 调用后端 API。</span>
            </div>
          }
        />
      )}

      <ProTable<ApiKeyRow>
        columns={columns}
        actionRef={actionRef}
        cardBordered
        search={false}
        request={fetchKeys}
        rowKey="id"
        scroll={{ x: 1200 }}
        pagination={false}
        headerTitle={<Space><KeyOutlined /><span>机器身份密钥列表</span></Space>}
        toolBarRender={() => [
          canManage ? (
            <Button key="add" type="primary" icon={<PlusOutlined />} onClick={openCreate}>
              新建 API Key
            </Button>
          ) : null,
        ]}
      />

      <Modal
        title="新建 API Key"
        open={createOpen}
        onOk={submitCreate}
        confirmLoading={creating}
        onCancel={() => setCreateOpen(false)}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" initialValues={{ role: 'OPERATOR' }}>
          <Form.Item name="name" label="密钥名称" rules={[{ required: true, message: '请输入用途/集成方名称' }]}>
            <Input placeholder="例如 OMS 批量导单同步" maxLength={80} />
          </Form.Item>
          <Form.Item name="role" label="授权角色" rules={[{ required: true }]}>
            <Select options={ROLE_OPTIONS} />
          </Form.Item>
          <Form.Item name="warehouseId" label="绑定仓库（留空则按角色跨仓）">
            <Select
              allowClear
              placeholder="不限仓库（全仓权限）"
              options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
            />
          </Form.Item>
          <Form.Item name="expiresAt" label="过期时间（选填，留空永不过期）">
            <DatePicker showTime style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
};

export default ApiKeysManage;
