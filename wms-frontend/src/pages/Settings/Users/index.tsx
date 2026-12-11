import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Form, Input, Modal, Select, Space } from 'antd';
import { CopyOutlined } from '@ant-design/icons';
import request from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { useAuthStore } from '../../../store/auth';
import { ROLE_LABEL, ROLE_OPTIONS } from './constants';
import { message, modal } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  IconPlus,
  V4Card,
  V4DataTable,
  V4FilterBar,
  V4PageHeader,
  V4StatusPill,
  type V4Column,
  type V4RowActionItem,
  type V4Tone,
} from '../../../components/v4';

interface UserRow {
  id: string;
  email: string;
  name: string;
  role: string;
  warehouseId: string | null;
  warehouse: { id: string; code: string; name: string } | null;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

interface WarehouseOption {
  id: string;
  code: string;
  name: string;
}

const ROLE_TONE: Record<string, V4Tone> = {
  SUPER_ADMIN: 'red',
  WAREHOUSE_ADMIN: 'amber',
  OPERATOR: 'primary',
  CUSTOMER_SERVICE: 'chart2',
  FINANCE: 'green',
  CUSTOMER: 'neutral',
};

const ROLE_EN: Record<string, string> = {
  SUPER_ADMIN: 'Super Admin',
  WAREHOUSE_ADMIN: 'Warehouse Admin',
  OPERATOR: 'Operator',
  CUSTOMER_SERVICE: 'Customer Service',
  FINANCE: 'Finance',
  CUSTOMER: 'Customer',
};

/** One-time temporary password display modal. Dismiss = gone. */
const TempPasswordModal: React.FC<{
  payload: { email: string; tempPassword: string; mode: 'create' | 'reset' } | null;
  onClose: () => void;
}> = ({ payload, onClose }) => {
  const { tr } = useI18n();
  return (
    <Modal
      open={!!payload}
      title={
        payload?.mode === 'create'
          ? tr('User Created', '用户已创建')
          : tr('Password Reset', '密码已重置')
      }
      onOk={onClose}
      onCancel={onClose}
      okText={tr('I have saved it', '我已保存')}
      cancelButtonProps={{ style: { display: 'none' } }}
      destroyOnHidden
    >
      <Alert
        type="warning"
        showIcon
        className="mb-4"
        message={tr('This temporary password is shown only once', '此临时密码仅显示一次')}
        description={tr(
          'It cannot be retrieved after closing this dialog. Share it securely and remind the user to change it on first login.',
          '关闭后无法再次查看。请立即交给对方，并提醒其首次登录后修改密码。',
        )}
      />
      <div className="mb-2 text-[13px]">
        <span className="text-v4-muted">{tr('Account:', '账号：')} </span>
        <span className="v4-mono font-semibold text-v4-heading">{payload?.email}</span>
      </div>
      <Space>
        <span className="text-[13px] text-v4-muted">{tr('Temporary Password:', '临时密码：')}</span>
        <span className="v4-mono text-[16px] font-bold text-v4-primary">{payload?.tempPassword}</span>
        <Button
          size="small"
          icon={<CopyOutlined />}
          onClick={() => {
            navigator.clipboard?.writeText(payload?.tempPassword ?? '');
            message.success(tr('Copied', '已复制'));
          }}
        >
          {tr('Copy', '复制')}
        </Button>
      </Space>
    </Modal>
  );
};

const UserManage: React.FC = () => {
  const { tr } = useI18n();
  const canWrite = useCan('user.write');
  const myId = useAuthStore((s) => s.userInfo?.id);

  const [rows, setRows] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);

  const [keyword, setKeyword] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [warehouseFilter, setWarehouseFilter] = useState('');
  const [activeFilter, setActiveFilter] = useState('');

  const [warehouses, setWarehouses] = useState<WarehouseOption[]>([]);
  const [editing, setEditing] = useState<UserRow | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tempPw, setTempPw] = useState<{ email: string; tempPassword: string; mode: 'create' | 'reset' } | null>(null);
  const [form] = Form.useForm();
  const selectedRole = Form.useWatch('role', form);
  const warehouseRequired = selectedRole === 'WAREHOUSE_ADMIN' || selectedRole === 'OPERATOR';

  useEffect(() => {
    request
      .get('/warehouses')
      .then((res: any) => setWarehouses(res?.data ?? []))
      .catch(() => {});
  }, []);

  const fetchList = useCallback(
    async (
      p = page,
      ps = pageSize,
      kw = keyword,
      rf = roleFilter,
      wf = warehouseFilter,
      af = activeFilter,
    ) => {
      setLoading(true);
      try {
        const res: any = await request.get('/users', {
          params: {
            page: p,
            pageSize: ps,
            keyword: kw.trim() || undefined,
            role: rf || undefined,
            isActive: af || undefined,
            warehouseId: wf || undefined,
          },
        });
        const data: UserRow[] = res?.data ?? [];
        setRows(data);
        setTotal(res?.pagination?.total ?? data.length);
      } catch {
        setRows([]);
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, keyword, roleFilter, warehouseFilter, activeFilter],
  );

  useEffect(() => {
    void fetchList(page, pageSize, keyword, roleFilter, warehouseFilter, activeFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, roleFilter, warehouseFilter, activeFilter]);

  const handleSearch = () => {
    setPage(1);
    void fetchList(1, pageSize, keyword, roleFilter, warehouseFilter, activeFilter);
  };

  const handleReset = () => {
    setKeyword('');
    setRoleFilter('');
    setWarehouseFilter('');
    setActiveFilter('');
    setPage(1);
    void fetchList(1, pageSize, '', '', '', '');
  };

  const openCreate = () => {
    form.resetFields();
    setEditing(null);
    setCreateOpen(true);
  };

  const openEdit = (row: UserRow) => {
    form.setFieldsValue({
      email: row.email,
      name: row.name,
      role: row.role,
      warehouseId: row.warehouseId ?? undefined,
    });
    setEditing(row);
    setCreateOpen(true);
  };

  const submit = async () => {
    try {
      const v = await form.validateFields();
      setSaving(true);
      if (editing) {
        await request.put(`/users/${editing.id}`, { ...v, warehouseId: v.warehouseId ?? null });
        message.success(tr('User updated', '用户已更新'));
      } else {
        const res: any = await request.post('/users', { ...v, warehouseId: v.warehouseId ?? null });
        setTempPw({ email: res?.data?.user?.email, tempPassword: res?.data?.tempPassword, mode: 'create' });
      }
      setCreateOpen(false);
      form.resetFields();
      void fetchList();
    } catch (e: any) {
      if (e?.errorFields) return;
      message.error(e?.response?.data?.message || e?.message || tr('Operation failed', '操作失败'));
    } finally {
      setSaving(false);
    }
  };

  const act = async (row: UserRow, action: 'deactivate' | 'reactivate' | 'reset-password') => {
    try {
      const res: any = await request.post(`/users/${row.id}/${action}`);
      if (action === 'reset-password') {
        setTempPw({ email: row.email, tempPassword: res?.data?.tempPassword, mode: 'reset' });
      } else {
        message.success(action === 'deactivate' ? tr('User deactivated', '已停用') : tr('User reactivated', '已启用'));
      }
      void fetchList();
    } catch (e: any) {
      message.error(e?.response?.data?.message || e?.message || tr('Operation failed', '操作失败'));
    }
  };

  const roleText = (r: string) => tr(ROLE_EN[r] ?? r, ROLE_LABEL[r] ?? r);

  const roleOptions = ROLE_OPTIONS.map((o) => ({
    value: o.value,
    label: roleText(o.value),
  }));

  const columns: V4Column<UserRow>[] = [
    { key: 'name', title: tr('Name', '姓名'), dataIndex: 'name', width: 150 },
    { key: 'email', title: tr('Email', '邮箱'), dataIndex: 'email', width: 240, mono: true },
    {
      key: 'role',
      title: tr('Role', '角色'),
      width: 150,
      render: (r) => <V4StatusPill label={roleText(r.role)} tone={ROLE_TONE[r.role] ?? 'neutral'} showDot={false} />,
    },
    {
      key: 'warehouse',
      title: tr('Warehouse', '所属仓库'),
      width: 170,
      render: (r) =>
        r.warehouse ? (
          <span>
            <span className="v4-mono text-[12px] text-v4-muted">{r.warehouse.code}</span> {r.warehouse.name}
          </span>
        ) : (
          <span className="text-v4-muted">{tr('All Warehouses', '全部')}</span>
        ),
    },
    {
      key: 'isActive',
      title: tr('Status', '状态'),
      width: 105,
      render: (r) => (
        <V4StatusPill
          label={r.isActive ? tr('Active', '启用') : tr('Disabled', '停用')}
          tone={r.isActive ? 'green' : 'neutral'}
        />
      ),
    },
    {
      key: 'lastLoginAt',
      title: tr('Last Login', '最近登录'),
      width: 175,
      mono: true,
      render: (r) =>
        r.lastLoginAt
          ? new Date(r.lastLoginAt).toLocaleString('zh-CN', { hour12: false })
          : tr('Never', '从未'),
    },
  ];

  const getRowActions = (row: UserRow): V4RowActionItem[] => {
    if (!canWrite) return [];
    const isSelf = row.id === myId;
    const actions: V4RowActionItem[] = [
      {
        key: 'edit',
        label: tr('Edit', '编辑'),
        onClick: () => openEdit(row),
      },
      {
        key: 'reset',
        label: tr('Reset Password', '重置密码'),
        onClick: () =>
          modal.confirm({
            title: tr('Reset password?', '重置密码？'),
            content: tr(
              'A new temporary password will be generated and the old password invalidated immediately.',
              '将生成新的临时密码，旧密码立即失效。',
            ),
            okText: tr('Reset', '重置'),
            cancelText: tr('Cancel', '取消'),
            onOk: () => act(row, 'reset-password'),
          }),
      },
    ];
    if (row.isActive) {
      actions.push({
        key: 'deactivate',
        label: tr('Deactivate', '停用'),
        danger: true,
        disabled: isSelf,
        onClick: () =>
          modal.confirm({
            title: tr('Deactivate this account?', '停用该账号？'),
            content: tr(
              'The user will immediately lose access and active sessions will be invalidated.',
              '对方将立即无法登录，已登录的会话也会失效。',
            ),
            okText: tr('Deactivate', '停用'),
            okButtonProps: { danger: true },
            cancelText: tr('Cancel', '取消'),
            onOk: () => act(row, 'deactivate'),
          }),
      });
    } else {
      actions.push({
        key: 'reactivate',
        label: tr('Reactivate', '启用'),
        onClick: () => void act(row, 'reactivate'),
      });
    }
    return actions;
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Users & Roles', '用户管理')}
        subtitle={tr(
          'Create staff accounts, assign roles and warehouses, reset passwords, and deactivate accounts',
          '创建员工账号、分配角色与仓库、重置密码、停用离职账号',
        )}
        extra={
          canWrite && (
            <button type="button" onClick={openCreate} className="v4-btn-primary">
              <IconPlus />
              <span>{tr('New User', '新建用户')}</span>
            </button>
          )
        }
      />

      <V4Card title={tr('Staff Accounts', '账号列表')}>
        <V4FilterBar
          className="mb-4"
          searchValue={keyword}
          onSearchChange={setKeyword}
          onSearchSubmit={handleSearch}
          searchPlaceholder={tr('Search name or email...', '姓名 / 邮箱')}
          onReset={handleReset}
          onRefresh={() => void fetchList()}
          loading={loading}
          filters={
            <>
              <select
                aria-label={tr('Role filter', '角色')}
                value={roleFilter}
                onChange={(e) => {
                  setRoleFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select"
              >
                <option value="">{tr('All Roles', '全部角色')}</option>
                {roleOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <select
                aria-label={tr('Warehouse filter', '所属仓库')}
                value={warehouseFilter}
                onChange={(e) => {
                  setWarehouseFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select max-w-[200px]"
              >
                <option value="">{tr('All Warehouses', '全部仓库')}</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} {w.name}
                  </option>
                ))}
              </select>
              <select
                aria-label={tr('Status filter', '状态')}
                value={activeFilter}
                onChange={(e) => {
                  setActiveFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select"
              >
                <option value="">{tr('All Statuses', '全部状态')}</option>
                <option value="true">{tr('Active', '启用')}</option>
                <option value="false">{tr('Disabled', '停用')}</option>
              </select>
            </>
          }
        />

        <V4DataTable<UserRow>
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          rowActions={canWrite ? getRowActions : undefined}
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

      <Modal
        open={createOpen}
        title={editing ? tr(`Edit User · ${editing.email}`, `编辑用户 · ${editing.email}`) : tr('New User', '新建用户')}
        onCancel={() => {
          setCreateOpen(false);
          form.resetFields();
        }}
        footer={[
          <Button
            key="cancel"
            onClick={() => {
              setCreateOpen(false);
              form.resetFields();
            }}
          >
            {tr('Cancel', '取消')}
          </Button>,
          <Button key="ok" type="primary" loading={saving} onClick={submit}>
            {editing ? tr('Save', '保存') : tr('Create & Generate Temp Password', '创建并生成临时密码')}
          </Button>,
        ]}
        destroyOnHidden
      >
        {!editing && (
          <Alert
            type="info"
            showIcon
            className="mb-4"
            message={tr('Password generated by system', '密码由系统生成')}
            description={tr(
              'A one-time temporary password will be displayed after creation.',
              '创建后将显示一次性临时密码，请当场交给对方。',
            )}
          />
        )}
        <Form form={form} layout="vertical" name="user_form">
          <Form.Item
            name="email"
            label={tr('Email (Login ID)', '邮箱（登录账号）')}
            rules={[
              { required: true, message: tr('Please enter email', '请输入邮箱') },
              { type: 'email', message: tr('Invalid email address', '邮箱格式不正确') },
            ]}
          >
            <Input placeholder="name@company.com" autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="name"
            label={tr('Name', '姓名')}
            rules={[{ required: true, message: tr('Please enter name', '请输入姓名') }, { max: 50 }]}
          >
            <Input placeholder={tr('Staff name', '员工姓名')} />
          </Form.Item>
          <Form.Item
            name="role"
            label={tr('Role', '角色')}
            rules={[{ required: true, message: tr('Please select role', '请选择角色') }]}
            extra={editing && editing.id === myId ? tr('Cannot change your own role', '不能修改自己的角色') : undefined}
          >
            <Select options={roleOptions} disabled={!!editing && editing.id === myId} />
          </Form.Item>
          <Form.Item
            name="warehouseId"
            label={tr('Assigned Warehouse', '所属仓库')}
            rules={
              warehouseRequired
                ? [
                    {
                      required: true,
                      message: tr(
                        'Warehouse admins and operators must be assigned to a warehouse',
                        '仓库管理员与操作员必须分配所属仓库',
                      ),
                    },
                  ]
                : []
            }
            extra={
              warehouseRequired
                ? tr(
                    'Required: warehouse admins and operators are scoped to their assigned warehouse',
                    '必选：仓库管理员与操作员仅可操作所分配仓库的单据与库存',
                  )
                : tr(
                    'Leave blank for HQ multi-warehouse scope (Super Admin / Finance / CS), or assign a single warehouse',
                    '留空 = 总部跨仓视角（超级管理员、总部财务/客服通常留空；若指定仓库则仅看该仓）',
                  )
            }
          >
            <Select
              allowClear={!warehouseRequired}
              showSearch
              optionFilterProp="label"
              options={warehouses.map((w) => ({ label: `${w.code} ${w.name}`, value: w.id }))}
              placeholder={
                warehouseRequired
                  ? tr('Select warehouse', '请选择所属仓库')
                  : tr('All warehouses (blank) or select one', '全部仓库（留空）或指定单仓')
              }
            />
          </Form.Item>
        </Form>
      </Modal>

      <TempPasswordModal payload={tempPw} onClose={() => setTempPw(null)} />
    </div>
  );
};

export default UserManage;
