import React, { useCallback, useEffect, useState } from 'react';
import { Form, Input, InputNumber, Modal, Select, Switch } from 'antd';
import { useNavigate } from 'react-router-dom';
import request from '../../utils/request';
import { useCan } from '../../router/permissions';
import { useAuthStore } from '../../store/auth';
import { message, modal } from '../../utils/feedback';
import { useTabStore } from '../../store/tabs';
import { useI18n } from '../../i18n';
import {
  V4Card,
  V4DataTable,
  V4FilterBar,
  V4MiniRing,
  V4PageHeader,
  V4Segmented,
  V4StatusPill,
  IconPlus,
  type V4Column,
} from '../../components/v4';

interface CustomerItem {
  id: string;
  customerCode: string;
  name: string;
  contactName: string;
  phone: string;
  email?: string;
  address?: string;
  level: 'NORMAL' | 'VIP' | 'VVIP';
  status: 'ACTIVE' | 'INACTIVE';
  settlementType?: string | null;
  billingCurrency?: string;
  creditLimit: number;
  balance: number;
  frozenBalance?: number;
  availableFunds?: number;
  customDimDivisor?: number | null;
  enforcePrepaidHold?: boolean;
  createdAt: string;
}

const CustomerList: React.FC = () => {
  const { tr } = useI18n();
  const canWrite = useCan('customer.write');
  const userRole = useAuthStore((s) => s.userInfo?.role);
  const canEditFinanceFields = userRole === 'SUPER_ADMIN' || userRole === 'FINANCE';
  const navigate = useNavigate();
  const addTab = useTabStore((s) => s.addTab);

  const [rows, setRows] = useState<CustomerItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'mine'>('all');
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerItem | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<CustomerItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();

  const fetchCustomers = useCallback(
    async (p = page, ps = pageSize, kw = keyword, st = statusFilter, sc = scopeFilter) => {
      setLoading(true);
      try {
        const res: any = await request.get('/customers', {
          params: {
            page: p,
            pageSize: ps,
            keyword: kw.trim() || undefined,
            status: st || undefined,
            scope: sc === 'mine' ? 'mine' : undefined,
          },
        });
        const list: CustomerItem[] = Array.isArray(res?.data) ? res.data : [];
        setRows(list);
        setTotal(res?.pagination?.total ?? list.length);
        setSelectedCustomer((prev) =>
          prev ? list.find((c) => c.id === prev.id) ?? list[0] ?? null : list[0] ?? null
        );
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, keyword, statusFilter, scopeFilter]
  );

  useEffect(() => {
    void fetchCustomers(page, pageSize, keyword, statusFilter, scopeFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, statusFilter, scopeFilter]);

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({
      level: 'NORMAL',
      status: 'ACTIVE',
      settlementType: 'prepaid',
      billingCurrency: 'CAD',
      creditLimit: 0,
      enforcePrepaidHold: true,
    });
    setModalOpen(true);
  };

  const openEdit = (item: CustomerItem) => {
    setEditing(item);
    form.setFieldsValue(item);
    setModalOpen(true);
  };

  const handleSave = async () => {
    const vals = await form.validateFields();
    setSaving(true);
    try {
      const payload = { ...vals };
      const requestedStatus = payload.status;
      delete payload.status;
      if (!canEditFinanceFields) {
        delete payload.creditLimit;
        delete payload.enforcePrepaidHold;
        delete payload.minMonthlyCharge;
        delete payload.freeStorageDays;
        delete payload.billingCurrency;
        delete payload.customDimDivisor;
      }
      if (editing) {
        await request.put(`/customers/${editing.id}`, payload);
        if (requestedStatus && requestedStatus !== editing.status) {
          await request.put(`/customers/${editing.id}/status`, { status: requestedStatus });
        }
        message.success(tr('Customer updated', '客户信息已更新'));
      } else {
        await request.post('/customers', payload);
        message.success(tr('Customer created', '客户已新增'));
      }
      setModalOpen(false);
      void fetchCustomers();
    } catch (err: any) {
      message.error(err?.response?.data?.message || tr('Save failed', '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = (item: CustomerItem) => {
    const nextStatus = item.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
    modal.confirm({
      title:
        nextStatus === 'INACTIVE'
          ? tr(`Deactivate ${item.name}?`, `确认停用客户 ${item.name}？`)
          : tr(`Reactivate ${item.name}?`, `确认重新启用 ${item.name}？`),
      onOk: async () => {
        await request.put(`/customers/${item.id}/status`, { status: nextStatus });
        message.success(tr('Customer status updated', '客户状态已更新'));
        void fetchCustomers();
      },
    });
  };

  const columns: V4Column<CustomerItem>[] = [
    {
      key: 'name',
      title: tr('Customer', '客户名称'),
      dataIndex: 'name',
      sortable: true,
      render: (r) => {
        const initials = (r.name || 'CU').slice(0, 2).toUpperCase();
        return (
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[11px] font-bold"
              style={{ backgroundColor: 'var(--primary-tint)', color: 'var(--primary)' }}
            >
              {initials}
            </span>
            <div className="min-w-0">
              <div className="font-semibold text-v4-ink truncate">{r.name}</div>
              <div className="v4-mono text-[11px] text-v4-muted">{r.customerCode}</div>
            </div>
          </div>
        );
      },
    },
    {
      key: 'contactName',
      title: tr('Contact', '联系人'),
      dataIndex: 'contactName',
      render: (r) => (
        <div>
          <div className="text-[12.5px] font-medium text-v4-ink">{r.contactName || '—'}</div>
          <div className="v4-mono text-[11px] text-v4-muted">{r.phone || '—'}</div>
        </div>
      ),
    },
    {
      key: 'level',
      title: tr('Tier', '等级'),
      dataIndex: 'level',
      sortable: true,
      render: (r) => (
        <V4StatusPill
          label={r.level}
          tone={r.level === 'VVIP' ? 'green' : r.level === 'VIP' ? 'primary' : 'neutral'}
        />
      ),
    },
    {
      key: 'balance',
      title: tr('Balance', '账户余额'),
      dataIndex: 'balance',
      sortable: true,
      align: 'right',
      mono: true,
      render: (r) => (
        <span
          className="font-bold"
          style={{ color: Number(r.balance) < 0 ? 'var(--status-red)' : 'var(--status-green)' }}
        >
          {Number(r.balance ?? 0).toFixed(2)}
        </span>
      ),
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      dataIndex: 'status',
      render: (r) => (
        <V4StatusPill
          label={r.status === 'ACTIVE' ? tr('Active', '正常') : tr('Inactive', '停用')}
          tone={r.status === 'ACTIVE' ? 'green' : 'red'}
        />
      ),
    },
  ];

  const creditUsagePct = selectedCustomer
    ? selectedCustomer.creditLimit > 0
      ? Math.min(
          100,
          Math.max(
            0,
            Math.round((Math.max(0, -selectedCustomer.balance) / selectedCustomer.creditLimit) * 100)
          )
        )
      : 0
    : 0;

  const tierHealthPct = selectedCustomer
    ? selectedCustomer.level === 'VVIP'
      ? 96
      : selectedCustomer.level === 'VIP'
        ? 82
        : 65
    : 0;

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Customer Directory', '客户列表与档案')}
        subtitle={tr(
          'Manage customer profiles, credit limits, account balances & active status',
          '管理客户基础档案、信用额度、余额状态与账户流水'
        )}
      />

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_330px] gap-5 items-start">
        {/* Left: Separated Floating Row Strips */}
        <V4Card>
          <V4DataTable
            columns={columns}
            dataSource={rows}
            rowKey="id"
            loading={loading}
            selectedRowKey={selectedCustomer?.id ?? null}
            onRowClick={(r) => setSelectedCustomer(r)}
            toolbar={
              <V4FilterBar
                searchValue={keyword}
                onSearchChange={setKeyword}
                onSearchSubmit={() => {
                  setPage(1);
                  void fetchCustomers(1, pageSize, keyword, statusFilter);
                }}
                searchPlaceholder={tr('Search customer name, code, phone...', '搜索客户名称、代码、电话…')}
                filters={
                  <div className="flex items-center gap-2">
                    <V4Segmented
                      value={scopeFilter}
                      onChange={(v) => {
                        setPage(1);
                        setScopeFilter(v as 'all' | 'mine');
                      }}
                      options={[
                        { value: 'all', label: tr('All Customers', '全部客户') },
                        { value: 'mine', label: tr('My Customers', '我的客户') },
                      ]}
                    />
                    <select
                      aria-label={tr('Status Filter', '状态筛选')}
                      value={statusFilter}
                      onChange={(e) => {
                        setPage(1);
                        setStatusFilter(e.target.value);
                      }}
                      className="v4-select"
                    >
                      <option value="">{tr('All Status', '全部状态')}</option>
                      <option value="ACTIVE">{tr('Active', '正常')}</option>
                      <option value="INACTIVE">{tr('Inactive', '停用')}</option>
                    </select>
                  </div>
                }
                onReset={() => {
                  setKeyword('');
                  setStatusFilter('');
                  setPage(1);
                  void fetchCustomers(1, pageSize, '', '');
                }}
                onRefresh={() => void fetchCustomers()}
                loading={loading}
                extra={
                  canWrite ? (
                    <button type="button" onClick={openCreate} className="v4-btn-primary">
                      <IconPlus />
                      <span>{tr('Add Customer', '新增客户')}</span>
                    </button>
                  ) : null
                }
              />
            }
            rowActions={(r) => [
              ...(canWrite
                ? [{ key: 'edit', label: tr('Edit', '编辑'), onClick: () => openEdit(r) }]
                : []),
              {
                key: 'flow',
                label: tr('Account Ledger', '查看账户流水'),
                onClick: () => {
                  addTab({ key: '/customer/account-flow', title: 'Account Ledger', path: '/customer/account-flow' });
                  navigate('/customer/account-flow');
                },
              },
              ...(canWrite
                ? [
                    {
                      key: 'toggle',
                      label: r.status === 'ACTIVE' ? tr('Deactivate', '停用客户') : tr('Activate', '启用客户'),
                      danger: r.status === 'ACTIVE',
                      onClick: () => handleToggleStatus(r),
                    },
                  ]
                : []),
            ]}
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

        {/* Right: V4 Customer Detail Panel */}
        <V4Card className="space-y-5">
          {selectedCustomer ? (
            <>
              <div className="border-b border-v4-border pb-4 text-center">
                <div
                  className="mx-auto mb-2.5 flex h-16 w-16 items-center justify-center rounded-full text-[20px] font-bold"
                  style={{ backgroundColor: 'var(--primary-tint)', color: 'var(--primary)' }}
                >
                  {(selectedCustomer.name || 'CU').slice(0, 2).toUpperCase()}
                </div>
                <div className="text-[16px] font-bold text-v4-heading">{selectedCustomer.name}</div>
                <div className="mt-0.5 v4-mono text-[12px] text-v4-muted">
                  {selectedCustomer.customerCode} · {selectedCustomer.level}
                </div>
              </div>

              <div className="space-y-2 text-[12.5px]">
                <div className="text-[12.5px] font-bold text-v4-heading">
                  {tr('Account Summary', '档案与联系信息')}
                </div>
                <div className="flex justify-between text-v4-muted">
                  <span>{tr('Contact', '联系人')}</span>
                  <span className="font-semibold text-v4-ink">{selectedCustomer.contactName || '—'}</span>
                </div>
                <div className="flex justify-between text-v4-muted">
                  <span>{tr('Phone', '联系电话')}</span>
                  <span className="v4-mono font-semibold text-v4-ink">{selectedCustomer.phone || '—'}</span>
                </div>
                <div className="flex justify-between text-v4-muted">
                  <span>{tr('Balance', '当前余额')}</span>
                  <span
                    className="v4-mono font-bold"
                    style={{
                      color:
                        Number(selectedCustomer.balance) < 0
                          ? 'var(--status-red)'
                          : 'var(--status-green)',
                    }}
                  >
                    {Number(selectedCustomer.balance ?? 0).toFixed(2)} {selectedCustomer.billingCurrency || 'CAD'}
                  </span>
                </div>
                <div className="flex justify-between text-v4-muted">
                  <span>{tr('Frozen Hold', '在途/未出账冻结')}</span>
                  <span className="v4-mono font-semibold text-v4-amber">
                    {Number(selectedCustomer.frozenBalance ?? 0).toFixed(2)}
                  </span>
                </div>
                <div className="flex justify-between text-v4-muted">
                  <span>{tr('Credit Limit', '信用额度')}</span>
                  <span className="v4-mono font-semibold text-v4-ink">
                    {Number(selectedCustomer.creditLimit ?? 0).toFixed(2)}
                  </span>
                </div>
                <div className="flex justify-between text-v4-muted">
                  <span>{tr('Available Funds', '可用发货资金')}</span>
                  <span
                    className="v4-mono font-bold"
                    style={{
                      color:
                        Number(selectedCustomer.availableFunds ?? 0) < 0
                          ? 'var(--status-red)'
                          : 'var(--status-green)',
                    }}
                  >
                    {Number(
                      selectedCustomer.availableFunds ??
                        selectedCustomer.balance - (selectedCustomer.frozenBalance ?? 0) + selectedCustomer.creditLimit
                    ).toFixed(2)}
                  </span>
                </div>
                <div className="flex justify-between text-v4-muted">
                  <span>{tr('DIM Divisor', '专属体积重除数')}</span>
                  <span className="v4-mono font-semibold text-v4-ink">
                    {selectedCustomer.customDimDivisor ? `/${selectedCustomer.customDimDivisor}` : tr('Card Default', '跟随价卡')}
                  </span>
                </div>
                <div className="flex justify-between text-v4-muted">
                  <span>{tr('Prepaid Hold Gate', '欠费自动挂起')}</span>
                  <V4StatusPill
                    label={selectedCustomer.enforcePrepaidHold === false ? tr('Off', '已关闭') : tr('On', '已启用')}
                    tone={selectedCustomer.enforcePrepaidHold === false ? 'neutral' : 'green'}
                    showDot={false}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <V4MiniRing
                  percent={100 - creditUsagePct}
                  label={tr('Credit Headroom', '可用额度')}
                  color="var(--status-amber-dot)"
                />
                <V4MiniRing
                  percent={tierHealthPct}
                  label={tr('Tier Score', '等级评分')}
                  color="var(--primary)"
                />
              </div>

              <div className="flex gap-2 pt-1">
                {canWrite && (
                  <button
                    type="button"
                    onClick={() => openEdit(selectedCustomer)}
                    className="v4-btn-primary flex-1 h-9 text-[12px]"
                  >
                    {tr('Edit Profile', '编辑档案')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    addTab({
                      key: '/customer/account-flow',
                      title: 'Account Ledger',
                      path: '/customer/account-flow',
                    });
                    navigate('/customer/account-flow');
                  }}
                  className="v4-btn-ghost flex-1 h-9 text-[12px]"
                >
                  {tr('Ledger', '账户流水')}
                </button>
              </div>
            </>
          ) : (
            <div className="py-12 text-center text-[13px] text-v4-muted">
              {tr('Select a customer row to inspect details', '点击左侧客户行查看详细档案')}
            </div>
          )}
        </V4Card>
      </div>

      <Modal
        open={modalOpen}
        title={editing ? tr(`Edit ${editing.name}`, `编辑客户 · ${editing.name}`) : tr('Add Customer', '新增客户')}
        onCancel={() => setModalOpen(false)}
        onOk={handleSave}
        confirmLoading={saving}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <div className="grid grid-cols-2 gap-3">
            <Form.Item
              name="customerCode"
              label={tr('Customer Code', '客户代码')}
              rules={[{ required: true, message: tr('Required', '请输入客户代码') }]}
            >
              <Input disabled={Boolean(editing)} placeholder="CUST-001" />
            </Form.Item>
            <Form.Item
              name="name"
              label={tr('Customer Name', '客户名称')}
              rules={[{ required: true, message: tr('Required', '请输入客户名称') }]}
            >
              <Input />
            </Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="contactName" label={tr('Contact Person', '联系人')}>
              <Input />
            </Form.Item>
            <Form.Item name="phone" label={tr('Phone', '联系电话')}>
              <Input />
            </Form.Item>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Form.Item name="level" label={tr('Tier', '客户等级')}>
              <Select
                options={[
                  { value: 'NORMAL', label: 'NORMAL' },
                  { value: 'VIP', label: 'VIP' },
                  { value: 'VVIP', label: 'VVIP' },
                ]}
              />
            </Form.Item>
            <Form.Item name="status" label={tr('Status', '状态')}>
              <Select
                options={[
                  { value: 'ACTIVE', label: tr('Active', '正常') },
                  { value: 'INACTIVE', label: tr('Inactive', '停用') },
                ]}
              />
            </Form.Item>
            <Form.Item name="creditLimit" label={tr('Credit Limit', '信用额度')}>
              <InputNumber min={0} disabled={!canEditFinanceFields} style={{ width: '100%' }} />
            </Form.Item>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Form.Item name="settlementType" label={tr('Settlement', '结算方式')}>
              <Select
                options={[
                  { value: 'prepaid', label: tr('Prepaid', '预付费 (Prepaid)') },
                  { value: 'credit', label: tr('Credit', '授信月结 (Credit)') },
                ]}
              />
            </Form.Item>
            <Form.Item
              name="customDimDivisor"
              label={tr('Custom DIM Divisor', '专属体积重除数')}
              tooltip={tr('Leave empty to use rate card default (5000)', '留空则沿用价卡默认除数')}
            >
              <InputNumber min={100} max={100000} precision={0} disabled={!canEditFinanceFields} style={{ width: '100%' }} placeholder="5000 / 6000" />
            </Form.Item>
            <Form.Item
              name="enforcePrepaidHold"
              label={tr('Funds Hold Gate', '欠费自动挂起')}
              valuePropName="checked"
            >
              <Switch disabled={!canEditFinanceFields} />
            </Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item
              name="minMonthlyCharge"
              label={tr('Min Monthly Charge', '月最低消费保底')}
              tooltip={tr('If monthly bill is below this floor, auto-bill shortfall', '月账单低于合同保底额时自动补差')}
            >
              <InputNumber min={0} precision={2} disabled={!canEditFinanceFields} style={{ width: '100%' }} placeholder="0.00" />
            </Form.Item>
            <Form.Item
              name="freeStorageDays"
              label={tr('Free Storage Days', '入库免仓租天数')}
              tooltip={tr('Waive daily storage rent for lots within N days of inbound', '入库前 N 天免收仓租（留空走价卡默认）')}
            >
              <InputNumber min={0} max={365} precision={0} disabled={!canEditFinanceFields} style={{ width: '100%' }} placeholder="0" />
            </Form.Item>
          </div>
          <Form.Item
            name="invoiceLocale"
            label={tr('Invoice Export Language', '账单导出语言')}
            tooltip={tr('Language used for commercial PDF & XLSX monthly bills', '该货主导出 PDF / XLSX 月度商业发票时使用的默认语言')}
          >
            <Select
              options={[
                { value: 'en-US', label: tr('English (en-US)', '英文商业发票 (en-US)') },
                { value: 'zh-CN', label: tr('Chinese (zh-CN)', '中文对账单 (zh-CN)') },
              ]}
            />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default CustomerList;
