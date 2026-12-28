import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  DatePicker,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  Tag,
} from 'antd';
import dayjs from 'dayjs';
import request from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { formatCustomerLabel } from '../../../utils/customerLabel';
import {
  IconPlus,
  V4Card,
  V4DataTable,
  V4FilterBar,
  V4PageHeader,
  V4StatusPill,
  type V4Column,
  type V4Tone,
} from '../../../components/v4';

interface SurchargeRow {
  id: string;
  code: string;
  name: string;
  calcType: 'FLAT' | 'PERCENT_OF_BASE' | 'PASS_THROUGH' | string;
  value: string | number | null;
  taxable: boolean;
  carrier: string | null;
  appliesTo: 'SHIPPING' | 'HANDLING' | 'ALL' | string;
  note: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  isActive: boolean;
  customerId?: string | null;
  customerScope?: string;
  customer?: { id: string; code: string; name: string } | null;
  conditionsJson?: string;
  priority?: number;
  perUnit?: 'ORDER' | 'PARCEL' | 'ITEM' | 'KG' | string;
}

const CALC_TONE: Record<string, V4Tone> = {
  FLAT: 'primary',
  PERCENT_OF_BASE: 'chart2',
  PASS_THROUGH: 'amber',
};

const fmtDay = (v: string | null): string => (v ? String(v).slice(0, 10) : '—');

const SurchargeManage: React.FC = () => {
  const { tr } = useI18n();
  const canWrite = useCan('billing.config');

  const [rows, setRows] = useState<SurchargeRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);

  const [codeFilter, setCodeFilter] = useState('');
  const [calcTypeFilter, setCalcTypeFilter] = useState('');
  const [carrierFilter, setCarrierFilter] = useState('');
  const [activeFilter, setActiveFilter] = useState('');

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<SurchargeRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();
  const [fuelRates, setFuelRates] = useState<any[]>([]);
  const [fuelOpen, setFuelOpen] = useState(false);
  const [fuelForm] = Form.useForm();
  const [customers, setCustomers] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [simOpen, setSimOpen] = useState(false);
  const [simOrderNo, setSimOrderNo] = useState('');
  const [simLoading, setSimLoading] = useState(false);
  const [simResult, setSimResult] = useState<any>(null);
  const calcType = Form.useWatch('calcType', form);
  const isPassThrough = calcType === 'PASS_THROUGH';

  const calcLabel = (t: string) => {
    if (t === 'FLAT') return tr('Flat', '固定');
    if (t === 'PERCENT_OF_BASE') return tr('% of Base Freight', '按基础运费百分比');
    if (t === 'PASS_THROUGH') return tr('Pass-through', '实报实销');
    return t;
  };

  const calcOptions = [
    { value: 'FLAT', label: tr('Flat', '固定') },
    { value: 'PERCENT_OF_BASE', label: tr('% of Base Freight', '按基础运费百分比') },
    { value: 'PASS_THROUGH', label: tr('Pass-through', '实报实销') },
  ];

  const appliesLabel = (a: string) => {
    if (a === 'SHIPPING') return tr('Shipping', '运费');
    if (a === 'HANDLING') return tr('Handling', '操作费');
    if (a === 'ALL') return tr('All', '全部');
    return a;
  };

  const appliesOptions = [
    { value: 'SHIPPING', label: tr('Shipping', '运费') },
    { value: 'HANDLING', label: tr('Handling', '操作费') },
    { value: 'ALL', label: tr('All', '全部') },
  ];

  const fmtValue = (r: SurchargeRow): string => {
    if (r.calcType === 'PASS_THROUGH' || r.value === null || r.value === undefined) {
      return tr('Pass-through', '实报实销');
    }
    const n = Number(r.value);
    if (!Number.isFinite(n)) return tr('Pass-through', '实报实销');
    return r.calcType === 'PERCENT_OF_BASE'
      ? `${n.toLocaleString('en-CA', { maximumFractionDigits: 4 })} %`
      : n.toLocaleString('en-CA', { maximumFractionDigits: 4 });
  };

  const fetchList = useCallback(
    async (
      p = page,
      ps = pageSize,
      code = codeFilter,
      ct = calcTypeFilter,
      car = carrierFilter,
      act = activeFilter,
    ) => {
      setLoading(true);
      try {
        const res: any = await request.get('/surcharges', {
          params: {
            page: p,
            pageSize: ps,
            code: code.trim() || undefined,
            calcType: ct || undefined,
            isActive: act || undefined,
            carrier: car.trim() || undefined,
          },
        });
        const data: SurchargeRow[] = res?.data ?? [];
        setRows(data);
        setTotal(res?.pagination?.total ?? data.length);
      } catch {
        setRows([]);
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, codeFilter, calcTypeFilter, carrierFilter, activeFilter],
  );

  const fetchFuelRates = useCallback(async () => {
    try {
      const res: any = await request.get('/finance-ops/fuel-rates');
      setFuelRates(Array.isArray(res?.data) ? res.data : []);
    } catch {
      setFuelRates([]);
    }
  }, []);

  useEffect(() => {
    void fetchList(page, pageSize, codeFilter, calcTypeFilter, carrierFilter, activeFilter);
    void fetchFuelRates();
    request.get('/customers', { params: { pageSize: 200 } }).then((res: any) => {
      setCustomers(Array.isArray(res?.data) ? res.data : []);
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, calcTypeFilter, activeFilter]);

  const handleSimulateOrder = async () => {
    if (!simOrderNo.trim()) {
      message.warning(tr('Enter an Order No or ID', '请输入出库单号或 ID'));
      return;
    }
    setSimLoading(true);
    try {
      const res: any = await request.post('/surcharges/simulate', { orderNo: simOrderNo.trim() });
      setSimResult(res?.data ?? null);
    } catch {
      setSimResult(null);
    } finally {
      setSimLoading(false);
    }
  };

  const handleCreateFuelRate = async () => {
    const v = await fuelForm.validateFields();
    await request.post('/finance-ops/fuel-rates', {
      carrier: v.carrier,
      serviceCode: v.serviceCode,
      ratePct: v.ratePct,
      effectiveFrom: v.effectiveFrom?.toISOString(),
      effectiveTo: v.effectiveTo ? v.effectiveTo.toISOString() : undefined,
      note: v.note,
    });
    message.success(tr('Fuel surcharge rate added', '燃油费率已添加'));
    setFuelOpen(false);
    fuelForm.resetFields();
    void fetchFuelRates();
  };

  const handleToggleFuelRate = async (id: string, isActive: boolean) => {
    await request.put(`/finance-ops/fuel-rates/${id}/toggle`, { isActive });
    void fetchFuelRates();
  };

  const handleSearch = () => {
    setPage(1);
    void fetchList(1, pageSize, codeFilter, calcTypeFilter, carrierFilter, activeFilter);
  };

  const handleReset = () => {
    setCodeFilter('');
    setCalcTypeFilter('');
    setCarrierFilter('');
    setActiveFilter('');
    setPage(1);
    void fetchList(1, pageSize, '', '', '', '');
  };

  const openCreate = () => {
    form.resetFields();
    form.setFieldsValue({ taxable: true, appliesTo: 'ALL', perUnit: 'ORDER', priority: 100 });
    setEditing(null);
    setOpen(true);
  };

  const openEdit = (row: SurchargeRow) => {
    form.resetFields();
    let parsedCond: Record<string, any> = {};
    try {
      parsedCond = row.conditionsJson ? JSON.parse(row.conditionsJson) : {};
    } catch {
      parsedCond = {};
    }
    form.setFieldsValue({
      code: row.code,
      calcType: row.calcType,
      name: row.name,
      value: row.calcType === 'PASS_THROUGH' || row.value === null ? undefined : Number(row.value),
      taxable: row.taxable,
      carrier: row.carrier ?? undefined,
      appliesTo: row.appliesTo,
      effectiveTo: row.effectiveTo ? dayjs(row.effectiveTo) : undefined,
      note: row.note ?? undefined,
      isActive: row.isActive,
      customerId: row.customerId ?? undefined,
      perUnit: row.perUnit ?? 'ORDER',
      priority: row.priority ?? 100,
      cond_minLongestSideCm: parsedCond.minLongestSideCm,
      cond_minGirthCm: parsedCond.minGirthCm,
      cond_minBillableKg: parsedCond.minBillableKg,
      cond_hazmat: Boolean(parsedCond.hazmat),
      cond_battery: Boolean(parsedCond.battery),
      cond_residential: Boolean(parsedCond.residential),
      cond_oda: Boolean(parsedCond.oda),
      cond_weekdays: parsedCond.weekdays ?? [],
      cond_dateFrom: parsedCond.dateFrom ? dayjs(parsedCond.dateFrom) : undefined,
      cond_dateTo: parsedCond.dateTo ? dayjs(parsedCond.dateTo) : undefined,
    });
    setEditing(row);
    setOpen(true);
  };

  const submit = async () => {
    try {
      const v = await form.validateFields();
      setSaving(true);
      const value = v.calcType === 'PASS_THROUGH' ? null : v.value;
      const day = (d: any) => (d ? d.format('YYYY-MM-DD') : undefined);
      const conditions: Record<string, unknown> = {};
      if (v.cond_minLongestSideCm != null) conditions.minLongestSideCm = Number(v.cond_minLongestSideCm);
      if (v.cond_minGirthCm != null) conditions.minGirthCm = Number(v.cond_minGirthCm);
      if (v.cond_minBillableKg != null) conditions.minBillableKg = Number(v.cond_minBillableKg);
      if (v.cond_hazmat) conditions.hazmat = true;
      if (v.cond_battery) conditions.battery = true;
      if (v.cond_residential) conditions.residential = true;
      if (v.cond_oda) conditions.oda = true;
      if (Array.isArray(v.cond_weekdays) && v.cond_weekdays.length > 0) conditions.weekdays = v.cond_weekdays;
      if (v.cond_dateFrom) conditions.dateFrom = day(v.cond_dateFrom);
      if (v.cond_dateTo) conditions.dateTo = day(v.cond_dateTo);

      if (editing) {
        await request.put(`/surcharges/${editing.id}`, {
          name: v.name,
          value,
          taxable: v.taxable,
          carrier: v.carrier ?? null,
          appliesTo: v.appliesTo,
          effectiveTo: v.effectiveTo ? day(v.effectiveTo) : null,
          note: v.note ?? null,
          isActive: v.isActive,
          perUnit: v.perUnit ?? 'ORDER',
          priority: v.priority ?? 100,
          conditions,
        });
        message.success(tr('Surcharge updated', '附加费已更新'));
      } else {
        await request.post('/surcharges', {
          code: v.code,
          name: v.name,
          calcType: v.calcType,
          value,
          taxable: v.taxable,
          carrier: v.carrier ?? undefined,
          appliesTo: v.appliesTo,
          effectiveFrom: day(v.effectiveFrom),
          effectiveTo: day(v.effectiveTo),
          note: v.note ?? undefined,
          customerId: v.customerId ?? undefined,
          perUnit: v.perUnit ?? 'ORDER',
          priority: v.priority ?? 100,
          conditions,
        });
        message.success(tr('Surcharge created', '附加费已创建'));
      }
      setOpen(false);
      form.resetFields();
      void fetchList();
    } catch (e: any) {
      if (e?.errorFields) return;
      message.error(e?.response?.data?.message || e?.message || tr('Operation failed', '操作失败'));
    } finally {
      setSaving(false);
    }
  };

  const columns: V4Column<SurchargeRow>[] = [
    { key: 'code', title: tr('Code', '代码'), dataIndex: 'code', width: 130, mono: true },
    {
      key: 'scope',
      title: tr('Scope', '生效范围'),
      width: 130,
      render: (r) =>
        r.customer ? (
          <Tag color="purple">{r.customer.code}</Tag>
        ) : (
          <Tag>{tr('Global', '全局公价')}</Tag>
        ),
    },
    { key: 'name', title: tr('Name', '名称'), dataIndex: 'name', width: 165 },
    {
      key: 'calcType',
      title: tr('Calculation', '计算方式'),
      width: 165,
      render: (r) => (
        <V4StatusPill label={calcLabel(r.calcType)} tone={CALC_TONE[r.calcType] ?? 'neutral'} showDot={false} />
      ),
    },
    {
      key: 'value',
      title: tr('Value', '数值'),
      width: 120,
      align: 'right',
      render: (r) =>
        r.calcType === 'PASS_THROUGH' ? (
          <span className="text-[12px] text-v4-muted">{tr('Pass-through', '实报实销')}</span>
        ) : (
          <span className="v4-mono font-bold text-v4-heading">{fmtValue(r)}</span>
        ),
    },
    {
      key: 'taxable',
      title: tr('Taxable', '计税'),
      width: 100,
      render: (r) => (
        <V4StatusPill
          label={r.taxable ? tr('Taxable', '计税') : tr('Exempt', '不计税')}
          tone={r.taxable ? 'green' : 'neutral'}
          showDot={false}
        />
      ),
    },
    {
      key: 'carrier',
      title: tr('Carrier', '承运商'),
      width: 130,
      render: (r) =>
        r.carrier ? (
          <span className="v4-mono">{r.carrier}</span>
        ) : (
          <span className="text-v4-muted">{tr('All', '全部')}</span>
        ),
    },
    {
      key: 'appliesTo',
      title: tr('Applies / Unit', '适用 / 计费单位'),
      width: 135,
      render: (r) => `${appliesLabel(r.appliesTo)} · ${r.perUnit || 'ORDER'}`,
    },
    {
      key: 'effectiveFrom',
      title: tr('Effective From', '生效起'),
      width: 120,
      mono: true,
      render: (r) => fmtDay(r.effectiveFrom),
    },
    {
      key: 'effectiveTo',
      title: tr('Effective To', '生效止'),
      width: 120,
      mono: true,
      render: (r) => (r.effectiveTo ? fmtDay(r.effectiveTo) : <span className="text-v4-muted">—</span>),
    },
    {
      key: 'isActive',
      title: tr('Status', '状态'),
      width: 100,
      render: (r) => (
        <V4StatusPill
          label={r.isActive ? tr('Active', '启用') : tr('Disabled', '停用')}
          tone={r.isActive ? 'green' : 'neutral'}
        />
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Surcharges', '附加费管理')}
        subtitle={tr(
          'Define flat, percent-of-base, and pass-through surcharges scoped by carrier and stage',
          '定义固定 / 按基础运费百分比 / 实报实销的附加费，按承运商与适用环节生效',
        )}
        extra={
          <Space>
            <Button onClick={() => { setSimResult(null); setSimOpen(true); }}>
              {tr('Simulate Order #', '订单附加费模拟')}
            </Button>
            {canWrite && (
              <>
                <Button onClick={() => setFuelOpen(true)}>
                  {tr('+ Fuel Surcharge Rate', '+ 新增燃油费率')}
                </Button>
                <button type="button" onClick={openCreate} className="v4-btn-primary">
                  <IconPlus />
                  <span>{tr('Add Surcharge', '新增附加费')}</span>
                </button>
              </>
            )}
          </Space>
        }
      />

      <Alert
        type="info"
        showIcon
        message={tr('Pass-through surcharge amounts come from carrier invoices', '实报实销的金额以承运商账单为准')}
        description={tr(
          'PASS_THROUGH surcharges (e.g. Fuel) carry no preset value here — actual amounts are entered when finalizing a bill and tax is recalculated. Maintain flat and percentage surcharges below.',
          'PASS_THROUGH（如燃油附加费）不在此录入金额：账单在 finalize 时补录实际金额并重算税额。固定值 / 百分比请在下方维护。',
        )}
      />

      <V4Card title={tr('Surcharge Rules', '附加费列表')}>
        <V4FilterBar
          className="mb-4"
          searchValue={codeFilter}
          onSearchChange={(v) => setCodeFilter(v.toUpperCase())}
          onSearchSubmit={handleSearch}
          searchPlaceholder={tr('Filter by code (e.g. FUEL)...', '按代码筛选（如 FUEL）…')}
          onReset={handleReset}
          onRefresh={() => void fetchList()}
          loading={loading}
          filters={
            <>
              <select
                aria-label={tr('Calculation type', '计算方式')}
                value={calcTypeFilter}
                onChange={(e) => {
                  setCalcTypeFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select"
              >
                <option value="">{tr('All Calculation Types', '全部计算方式')}</option>
                {calcOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={carrierFilter}
                onChange={(e) => setCarrierFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSearch();
                }}
                placeholder={tr('Carrier', '承运商')}
                className="v4-input w-[150px]"
              />
              <select
                aria-label={tr('Status', '状态')}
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

        <V4DataTable<SurchargeRow>
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          rowActions={
            canWrite
              ? (row) => [
                  {
                    key: 'edit',
                    label: tr('Edit', '编辑'),
                    onClick: () => openEdit(row),
                  },
                ]
              : undefined
          }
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
        open={open}
        title={
          editing
            ? tr(`Edit Surcharge · ${editing.code}`, `编辑附加费 · ${editing.code}`)
            : tr('Add Surcharge', '新增附加费')
        }
        onCancel={() => {
          setOpen(false);
          form.resetFields();
        }}
        footer={[
          <Button
            key="cancel"
            onClick={() => {
              setOpen(false);
              form.resetFields();
            }}
          >
            {tr('Cancel', '取消')}
          </Button>,
          <Button key="ok" type="primary" loading={saving} onClick={submit}>
            {editing ? tr('Save', '保存') : tr('Create', '创建')}
          </Button>,
        ]}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          name="surcharge_form"
          initialValues={{ taxable: true, appliesTo: 'ALL' }}
        >
          <Form.Item
            name="code"
            label={tr('Code', '代码')}
            rules={[
              { required: true, message: tr('Please enter code', '请输入代码') },
              {
                pattern: /^[A-Z0-9_]+$/,
                message: tr('Uppercase letters, digits, and underscore only (e.g. FUEL)', '仅大写字母、数字与下划线，如 FUEL'),
              },
            ]}
            extra={
              editing
                ? tr('Code cannot be modified after creation', '代码创建后不可修改')
                : tr('Unique identifier, immutable after creation (e.g. FUEL / PEAK)', '唯一标识，创建后不可修改，如 FUEL / PEAK')
            }
          >
            <Input
              placeholder="FUEL"
              disabled={!!editing}
              onChange={(e) => form.setFieldValue('code', e.target.value.toUpperCase())}
            />
          </Form.Item>
          <Form.Item
            name="calcType"
            label={tr('Calculation Type', '计算方式')}
            rules={[{ required: true, message: tr('Please select calculation type', '请选择计算方式') }]}
            extra={editing ? tr('Calculation type cannot be modified after creation', '计算方式创建后不可修改') : undefined}
          >
            <Select
              options={calcOptions}
              disabled={!!editing}
              onChange={(v) => {
                if (v === 'PASS_THROUGH') form.setFieldValue('value', undefined);
              }}
            />
          </Form.Item>
          <Form.Item
            name="name"
            label={tr('Name', '名称')}
            rules={[{ required: true, message: tr('Please enter name', '请输入名称') }, { max: 50 }]}
          >
            <Input placeholder={tr('Fuel Surcharge', '燃油附加费')} />
          </Form.Item>
          <Form.Item
            name="value"
            label={tr('Value', '数值')}
            dependencies={['calcType']}
            extra={
              isPassThrough
                ? tr('Entered from carrier invoice when finalizing a bill', '金额以承运商账单为准，在账单 finalize 时录入')
                : calcType === 'PERCENT_OF_BASE'
                  ? tr('Percent of base freight, 0–1000', '按基础运费百分比，0–1000')
                  : tr('Flat amount', '固定金额')
            }
            rules={
              isPassThrough
                ? []
                : [
                    { required: true, message: tr('Please enter value', '请输入数值') },
                    { type: 'number', min: 0, message: tr('Cannot be negative', '不能为负') },
                  ]
            }
          >
            <InputNumber
              style={{ width: '100%' }}
              min={0}
              max={calcType === 'PERCENT_OF_BASE' ? 1000 : undefined}
              step={0.0001}
              precision={4}
              disabled={isPassThrough}
              placeholder={isPassThrough ? tr('Pass-through — leave blank', '实报实销，无需填写') : '0.00'}
            />
          </Form.Item>
          <Form.Item
            name="taxable"
            label={tr('Taxable', '计税')}
            valuePropName="checked"
            extra={tr('Taxable surcharges are included in the sales tax base', '计税的附加费计入税额基础')}
          >
            <Switch />
          </Form.Item>
          <Form.Item
            name="carrier"
            label={tr('Carrier', '承运商')}
            extra={tr('Leave blank to apply to all carriers', '留空 = 适用全部承运商')}
          >
            <Input placeholder={tr('CANADAPOST / leave blank for all', 'CANADAPOST / 留空 = 全部')} />
          </Form.Item>
          <Form.Item
            name="appliesTo"
            label={tr('Applies To', '适用环节')}
            rules={[{ required: true, message: tr('Please select stage', '请选择适用环节') }]}
          >
            <Select options={appliesOptions} />
          </Form.Item>
          {!editing && (
            <Form.Item
              name="effectiveFrom"
              label={tr('Effective From', '生效起')}
              rules={[{ required: true, message: tr('Please select effective date', '请选择生效日期') }]}
            >
              <DatePicker style={{ width: '100%' }} />
            </Form.Item>
          )}
          <Form.Item
            name="effectiveTo"
            label={tr('Effective To', '生效止')}
            dependencies={['effectiveFrom']}
            extra={tr('Leave blank for ongoing validity', '留空表示长期有效')}
            rules={[
              ({ getFieldValue }) => ({
                validator: (_, value) => {
                  if (!value) return Promise.resolve();
                  const from = editing ? dayjs(editing.effectiveFrom) : getFieldValue('effectiveFrom');
                  if (from && !dayjs(value).isAfter(dayjs(from), 'day')) {
                    return Promise.reject(
                      new Error(tr('Effective To must be after Effective From', '生效止必须晚于生效起')),
                    );
                  }
                  return Promise.resolve();
                },
              }),
            ]}
          >
            <DatePicker style={{ width: '100%' }} />
          </Form.Item>
          {editing && (
            <Form.Item
              name="isActive"
              label={tr('Active', '启用')}
              valuePropName="checked"
              extra={tr('Disabled surcharges will not be applied to new bills', '停用后账单不再计算此附加费')}
            >
              <Switch />
            </Form.Item>
          )}
          {!editing && (
            <Form.Item
              name="customerId"
              label={tr('Customer Override (Optional)', '客户专属覆盖（留空 = 全局公价）')}
              extra={tr('Same code as a global rule overrides the global rule for this customer; set value=0 to exempt', '可与全局规则同 code，激活时覆盖该客户公价；金额填 0 即豁免')}
            >
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder={tr('Global default (all customers)', '全局默认（全部客户）')}
                options={customers.map((c) => ({ value: c.id, label: formatCustomerLabel(c) }))}
              />
            </Form.Item>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="perUnit" label={tr('Charge Unit', '计费单位')}>
              <Select
                options={[
                  { value: 'ORDER', label: tr('ORDER (Per Order)', 'ORDER (按单)') },
                  { value: 'PARCEL', label: tr('PARCEL (Per Parcel/Carton)', 'PARCEL (按包裹/箱)') },
                  { value: 'ITEM', label: tr('ITEM (Per Piece)', 'ITEM (按件)') },
                  { value: 'KG', label: tr('KG (Per Billable Weight)', 'KG (按计费重)') },
                ]}
              />
            </Form.Item>
            <Form.Item name="priority" label={tr('Priority', '优先级')}>
              <InputNumber className="w-full" />
            </Form.Item>
          </div>
          <div className="mb-3 rounded-[10px] border border-v4-border bg-v4-elevated p-3">
            <div className="mb-2 text-[12px] font-semibold text-v4-heading">
              {tr('Trigger Conditions (Optional — leave blank for unconditional)', '触发条件构造器（选填，留空则无条件触发）')}
            </div>
            <div className="grid grid-cols-3 gap-2">
              <Form.Item name="cond_minLongestSideCm" label={tr('Min Longest (cm)', '最长边 ≥ cm')} className="mb-2">
                <InputNumber min={0} className="w-full" placeholder="120" />
              </Form.Item>
              <Form.Item name="cond_minGirthCm" label={tr('Min Girth (cm)', '围长 ≥ cm')} className="mb-2">
                <InputNumber min={0} className="w-full" placeholder="260" />
              </Form.Item>
              <Form.Item name="cond_minBillableKg" label={tr('Min Weight (kg)', '计费重 ≥ kg')} className="mb-2">
                <InputNumber min={0} className="w-full" placeholder="23" />
              </Form.Item>
            </div>
            <div className="grid grid-cols-4 gap-2 mb-2">
              <Form.Item name="cond_hazmat" label={tr('Hazmat', '危险品')} valuePropName="checked" className="mb-0"><Switch size="small" /></Form.Item>
              <Form.Item name="cond_battery" label={tr('Battery', '带电')} valuePropName="checked" className="mb-0"><Switch size="small" /></Form.Item>
              <Form.Item name="cond_residential" label={tr('Residential', '住宅地址')} valuePropName="checked" className="mb-0"><Switch size="small" /></Form.Item>
              <Form.Item name="cond_oda" label={tr('ODA', '偏远地区')} valuePropName="checked" className="mb-0"><Switch size="small" /></Form.Item>
            </div>
            <Form.Item name="cond_weekdays" label={tr('Ship Weekdays (Warehouse TZ)', '发货星期（按仓库时区）')} className="mb-2">
              <Select
                mode="multiple"
                allowClear
                options={[
                  { value: 0, label: tr('Sun', '周日 (Sun)') },
                  { value: 1, label: tr('Mon', '周一 (Mon)') },
                  { value: 2, label: tr('Tue', '周二 (Tue)') },
                  { value: 3, label: tr('Wed', '周三 (Wed)') },
                  { value: 4, label: tr('Thu', '周四 (Thu)') },
                  { value: 5, label: tr('Fri', '周五 (Fri)') },
                  { value: 6, label: tr('Sat', '周六 (Sat)') },
                ]}
              />
            </Form.Item>
            <div className="grid grid-cols-2 gap-2">
              <Form.Item name="cond_dateFrom" label={tr('Peak Date From (incl.)', '旺季起（含）')} className="mb-0">
                <DatePicker className="w-full" />
              </Form.Item>
              <Form.Item name="cond_dateTo" label={tr('Peak Date To (excl.)', '旺季止（不含）')} className="mb-0">
                <DatePicker className="w-full" />
              </Form.Item>
            </div>
          </div>
          <Form.Item name="note" label={tr('Notes', '备注')}>
            <Input.TextArea rows={2} />
          </Form.Item>
        </Form>
      </Modal>
      <V4Card title={tr('Carrier Fuel Surcharge Schedule (M6.3)', '独立燃油费率表 (按承运商与生效期)')}>
        <Table<any>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={fuelRates}
          columns={[
            { title: tr('Carrier', '承运商'), dataIndex: 'carrier', width: 150 },
            { title: tr('Service Code', '服务代码'), dataIndex: 'serviceCode', width: 130, render: (v) => v || 'ALL' },
            {
              title: tr('Fuel Rate (%)', '燃油费率 (%)'),
              dataIndex: 'ratePct',
              width: 130,
              render: (v) => <Tag color="volcano">{Number(v).toFixed(2)}%</Tag>,
            },
            { title: tr('Effective From', '生效起'), dataIndex: 'effectiveFrom', width: 130, render: (v) => fmtDay(v) },
            { title: tr('Effective To', '生效止'), dataIndex: 'effectiveTo', width: 130, render: (v) => fmtDay(v) },
            { title: tr('Note', '说明'), dataIndex: 'note', render: (v) => v || '—' },
            {
              title: tr('Active', '启用'),
              width: 90,
              render: (_, r) => (
                <Switch
                  size="small"
                  checked={r.isActive}
                  disabled={!canWrite}
                  onChange={(checked) => void handleToggleFuelRate(r.id, checked)}
                />
              ),
            },
          ]}
        />
      </V4Card>

      <Modal
        title={tr('Add Fuel Surcharge Rate', '新增燃油费率')}
        open={fuelOpen}
        onOk={handleCreateFuelRate}
        onCancel={() => setFuelOpen(false)}
      >
        <Form form={fuelForm} layout="vertical">
          <Form.Item name="carrier" label={tr('Carrier', '承运商')} rules={[{ required: true }]}>
            <Input placeholder="Canada Post / UPS / FedEx" />
          </Form.Item>
          <Form.Item name="serviceCode" label={tr('Service Code (Optional)', '服务代码（可选）')}>
            <Input placeholder="GROUND / EXPRESS" />
          </Form.Item>
          <Form.Item name="ratePct" label={tr('Fuel Surcharge (%)', '燃油费率 (%)')} rules={[{ required: true }]}>
            <InputNumber min={0} max={200} step={0.25} className="w-full" />
          </Form.Item>
          <Form.Item name="effectiveFrom" label={tr('Effective From', '生效日期')} rules={[{ required: true }]} initialValue={dayjs()}>
            <DatePicker className="w-full" />
          </Form.Item>
          <Form.Item name="effectiveTo" label={tr('Effective To (Optional)', '失效日期（可选）')}>
            <DatePicker className="w-full" />
          </Form.Item>
          <Form.Item name="note" label={tr('Note', '备注')}><Input /></Form.Item>
        </Form>
      </Modal>
      <Modal
        title={tr('Simulate Surcharge Rules on Order', '出库单附加费规则试算模拟')}
        open={simOpen}
        onCancel={() => setSimOpen(false)}
        footer={null}
        width={680}
      >
        <div className="space-y-4">
          <Space.Compact className="w-full">
            <Input
              value={simOrderNo}
              onChange={(e) => setSimOrderNo(e.target.value)}
              onPressEnter={() => void handleSimulateOrder()}
              placeholder={tr('Enter Outbound Order No (e.g. OUT-261221-0001)', '输入出库单号或 ID，例如 OUT-261221-0001')}
              className="v4-mono"
            />
            <Button type="primary" loading={simLoading} onClick={() => void handleSimulateOrder()}>
              {tr('Simulate', '模拟计算')}
            </Button>
          </Space.Compact>
          {simResult && (
            <div className="space-y-3">
              {simResult.warnings?.length > 0 && (
                <Alert
                  type="warning"
                  showIcon
                  message={tr('Missing Dimension / Audit Warnings', '缺尺寸 / 计费核查告警')}
                  description={simResult.warnings.join('；')}
                />
              )}
              <Table<any>
                rowKey="id"
                size="small"
                pagination={false}
                dataSource={simResult.matched ?? []}
                columns={[
                  { title: tr('Code', '代码'), dataIndex: 'code', width: 120, render: (v) => <span className="v4-mono font-bold">{v}</span> },
                  { title: tr('Scope', '范围'), dataIndex: 'scope', width: 95, render: (v) => <Tag color={v === 'CUSTOMER' ? 'purple' : 'default'}>{v}</Tag> },
                  { title: tr('Unit', '单位'), dataIndex: 'perUnit', width: 85 },
                  { title: tr('Est. Value', '预估金额'), dataIndex: 'estimatedValue', width: 105, render: (v) => (v != null ? Number(v).toFixed(2) : 'PASS_THROUGH') },
                  {
                    title: tr('Matched Conditions', '命中条件'),
                    dataIndex: 'matchedConditions',
                    render: (arr: string[]) => (arr ?? []).join(', '),
                  },
                ]}
              />
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
};

export default SurchargeManage;
