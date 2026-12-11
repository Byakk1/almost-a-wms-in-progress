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
  Switch,
} from 'antd';
import dayjs from 'dayjs';
import request from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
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

interface TaxRateRow {
  id: string;
  countryCode: string;
  jurisdiction: string;
  taxType: 'GST' | 'HST' | 'PST' | 'QST' | 'EXPORT' | string;
  ratePercent: string | number;
  effectiveFrom: string;
  effectiveTo: string | null;
  isActive: boolean;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

const TAX_TYPE_TONE: Record<string, V4Tone> = {
  GST: 'primary',
  HST: 'chart2',
  PST: 'amber',
  QST: 'red',
  EXPORT: 'green',
};

/** Keep up to 3 decimal places without rounding 9.975 to 9.98. */
const fmtRate = (v: string | number): string => {
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString('en-CA', { maximumFractionDigits: 3 }) : '—';
};
const fmtDay = (v: string | null): string => (v ? String(v).slice(0, 10) : '—');

const TaxRateManage: React.FC = () => {
  const { tr } = useI18n();
  const canWrite = useCan('billing.config');

  const [rows, setRows] = useState<TaxRateRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);

  const [countryFilter, setCountryFilter] = useState('');
  const [jurisdictionFilter, setJurisdictionFilter] = useState('');
  const [taxTypeFilter, setTaxTypeFilter] = useState('');
  const [activeFilter, setActiveFilter] = useState('');

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<TaxRateRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();

  const taxTypeLabel = (t: string) => {
    if (t === 'EXPORT') return tr('Export Zero-Rated', '出口零税率');
    return t;
  };

  const taxTypeOptions = [
    { value: 'GST', label: 'GST' },
    { value: 'HST', label: 'HST' },
    { value: 'PST', label: 'PST' },
    { value: 'QST', label: 'QST' },
    { value: 'EXPORT', label: tr('Export Zero-Rated', '出口零税率') },
  ];

  const fetchList = useCallback(
    async (
      p = page,
      ps = pageSize,
      cc = countryFilter,
      jur = jurisdictionFilter,
      tt = taxTypeFilter,
      act = activeFilter,
    ) => {
      setLoading(true);
      try {
        const res: any = await request.get('/tax-rates', {
          params: {
            page: p,
            pageSize: ps,
            countryCode: cc.trim() || undefined,
            jurisdiction: jur.trim() || undefined,
            taxType: tt || undefined,
            isActive: act || undefined,
          },
        });
        const data: TaxRateRow[] = res?.data ?? [];
        setRows(data);
        setTotal(res?.pagination?.total ?? data.length);
      } catch {
        setRows([]);
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, countryFilter, jurisdictionFilter, taxTypeFilter, activeFilter],
  );

  useEffect(() => {
    void fetchList(page, pageSize, countryFilter, jurisdictionFilter, taxTypeFilter, activeFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, taxTypeFilter, activeFilter]);

  const handleSearch = () => {
    setPage(1);
    void fetchList(1, pageSize, countryFilter, jurisdictionFilter, taxTypeFilter, activeFilter);
  };

  const handleReset = () => {
    setCountryFilter('');
    setJurisdictionFilter('');
    setTaxTypeFilter('');
    setActiveFilter('');
    setPage(1);
    void fetchList(1, pageSize, '', '', '', '');
  };

  const openCreate = () => {
    form.resetFields();
    setEditing(null);
    setOpen(true);
  };

  const openEdit = (row: TaxRateRow) => {
    form.resetFields();
    form.setFieldsValue({
      ratePercent: Number(row.ratePercent),
      effectiveTo: row.effectiveTo ? dayjs(row.effectiveTo) : undefined,
      isActive: row.isActive,
      note: row.note ?? undefined,
    });
    setEditing(row);
    setOpen(true);
  };

  const submit = async () => {
    try {
      const v = await form.validateFields();
      setSaving(true);
      // Serialise calendar dates as literal YYYY-MM-DD (avoid timezone shift from toISOString).
      const day = (d: any) => (d ? d.format('YYYY-MM-DD') : undefined);
      if (editing) {
        await request.put(`/tax-rates/${editing.id}`, {
          ratePercent: v.ratePercent,
          effectiveTo: v.effectiveTo ? day(v.effectiveTo) : null,
          isActive: v.isActive,
          note: v.note ?? null,
        });
        message.success(tr('Tax rate updated', '税率已更新'));
      } else {
        await request.post('/tax-rates', {
          countryCode: String(v.countryCode).toUpperCase(),
          jurisdiction: v.jurisdiction,
          taxType: v.taxType,
          ratePercent: v.ratePercent,
          effectiveFrom: day(v.effectiveFrom),
          effectiveTo: day(v.effectiveTo),
          note: v.note ?? undefined,
        });
        message.success(tr('Tax rate added', '税率已新增'));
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

  const columns: V4Column<TaxRateRow>[] = [
    { key: 'countryCode', title: tr('Country', '国家'), dataIndex: 'countryCode', width: 90, mono: true },
    { key: 'jurisdiction', title: tr('Jurisdiction', '辖区'), dataIndex: 'jurisdiction', width: 110, mono: true },
    {
      key: 'taxType',
      title: tr('Tax Type', '税种'),
      width: 145,
      render: (r) => (
        <V4StatusPill label={taxTypeLabel(r.taxType)} tone={TAX_TYPE_TONE[r.taxType] ?? 'neutral'} showDot={false} />
      ),
    },
    {
      key: 'ratePercent',
      title: tr('Rate %', '税率 %'),
      width: 105,
      align: 'right',
      mono: true,
      render: (r) => <span className="v4-mono font-bold text-v4-heading">{fmtRate(r.ratePercent)}</span>,
    },
    {
      key: 'effectiveFrom',
      title: tr('Effective From', '生效起'),
      width: 130,
      mono: true,
      render: (r) => fmtDay(r.effectiveFrom),
    },
    {
      key: 'effectiveTo',
      title: tr('Effective To', '生效止'),
      width: 130,
      mono: true,
      render: (r) => (r.effectiveTo ? fmtDay(r.effectiveTo) : <span className="text-v4-muted">—</span>),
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
      key: 'note',
      title: tr('Notes', '备注'),
      render: (r) => r.note || <span className="text-v4-muted">—</span>,
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Tax Rates', '税率管理')}
        subtitle={tr(
          'Maintain GST / HST / PST / QST and export zero-rated tax schedules by destination',
          '按目的地国家 / 辖区维护 GST / HST / PST / QST 及出口零税率',
        )}
        extra={
          canWrite && (
            <button type="button" onClick={openCreate} className="v4-btn-primary">
              <IconPlus />
              <span>{tr('Add Tax Rate', '新增税率')}</span>
            </button>
          )
        }
      />

      <Alert
        type="info"
        showIcon
        message={tr(
          'Tax rates are statutory public data; bills resolve applicable rates at period end.',
          '税率为公法数据；账单在账期末解析适用税率。',
        )}
        description={tr(
          'Tax rates are unique per (country, jurisdiction, tax type, effective window). Historical bills retain their original rate — close the current row and add a new one rather than overwriting history.',
          '税率按 (国家, 辖区, 税种, 生效窗口) 唯一。历史账单永久保留其当时的税率——调价请结束当前行并新增一行，不要原地修改历史。',
        )}
      />

      <V4Card title={tr('Tax Schedule', '税率列表')}>
        <V4FilterBar
          className="mb-4"
          searchValue={jurisdictionFilter}
          onSearchChange={setJurisdictionFilter}
          onSearchSubmit={handleSearch}
          searchPlaceholder={tr('Jurisdiction (e.g. ON, BC, QC)...', '辖区代码（如 ON / BC / QC）…')}
          onReset={handleReset}
          onRefresh={() => void fetchList()}
          loading={loading}
          filters={
            <>
              <input
                type="text"
                value={countryFilter}
                onChange={(e) => setCountryFilter(e.target.value.toUpperCase())}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSearch();
                }}
                maxLength={2}
                placeholder={tr('Country (CA)', '国家 (CA)')}
                className="v4-input w-[125px] v4-mono"
              />
              <select
                aria-label={tr('Tax type', '税种')}
                value={taxTypeFilter}
                onChange={(e) => {
                  setTaxTypeFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select"
              >
                <option value="">{tr('All Tax Types', '全部税种')}</option>
                {taxTypeOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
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

        <V4DataTable<TaxRateRow>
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
            ? tr(
                `Edit Tax Rate · ${editing.countryCode}/${editing.jurisdiction} ${editing.taxType}`,
                `编辑税率 · ${editing.countryCode}/${editing.jurisdiction} ${editing.taxType}`,
              )
            : tr('Add Tax Rate', '新增税率')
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
        {editing && (
          <Alert
            type="warning"
            showIcon
            className="mb-4"
            message={tr('Close this row and add a new one to preserve history', '调整税率请结束当前行并新增一行，以保留历史')}
            description={tr(
              'Effective start, country, jurisdiction, and tax type are immutable; here you may end the validity window, deactivate, or update notes.',
              '生效起、国家、辖区、税种均不可原地修改；这里只能结束有效期、停用或改备注。',
            )}
          />
        )}
        <Form form={form} layout="vertical" name="tax_rate_form" initialValues={{ isActive: true }}>
          {!editing && (
            <>
              <Form.Item
                name="countryCode"
                label={tr('Country Code', '国家代码')}
                rules={[
                  { required: true, message: tr('Please enter country code', '请输入国家代码') },
                  { pattern: /^[A-Z]{2}$/, message: tr('Must be 2 uppercase letters, e.g. CA', '需为 2 位大写字母，如 CA') },
                ]}
              >
                <Input
                  placeholder="CA"
                  maxLength={2}
                  onChange={(e) => form.setFieldValue('countryCode', e.target.value.toUpperCase())}
                />
              </Form.Item>
              <Form.Item
                name="jurisdiction"
                label={tr('Jurisdiction / Province Code', '辖区 / 省份代码')}
                rules={[{ required: true, message: tr('Please enter jurisdiction code', '请输入辖区代码') }]}
              >
                <Input placeholder="ON / NSW / AU" />
              </Form.Item>
              <Form.Item
                name="taxType"
                label={tr('Tax Type', '税种')}
                rules={[{ required: true, message: tr('Please select tax type', '请选择税种') }]}
              >
                <Select options={taxTypeOptions} />
              </Form.Item>
              <Form.Item
                name="effectiveFrom"
                label={tr('Effective From', '生效起')}
                rules={[{ required: true, message: tr('Please select effective start date', '请选择生效日期') }]}
              >
                <DatePicker style={{ width: '100%' }} />
              </Form.Item>
            </>
          )}
          <Form.Item
            name="ratePercent"
            label={tr('Rate %', '税率 %')}
            rules={[
              { required: true, message: tr('Please enter tax rate', '请输入税率') },
              { type: 'number', min: 0, max: 100, message: tr('Rate must be 0–100', '税率需在 0–100 之间') },
            ]}
          >
            <InputNumber style={{ width: '100%' }} min={0} max={100} step={0.001} precision={3} addonAfter="%" />
          </Form.Item>
          <Form.Item
            name="effectiveTo"
            label={tr('Effective To', '生效止')}
            dependencies={['effectiveFrom']}
            extra={
              editing
                ? tr('Leave blank for ongoing; set an end date to preserve history', '留空表示长期有效；结束一行即可保留历史')
                : tr('Leave blank for ongoing until superseded by a newer row', '留空表示长期有效（直到新增更晚生效的一行）')
            }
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
              extra={tr('Disabled rows are skipped for new bills; historical bills are unaffected', '停用后账单不再解析此行；历史账单不受影响')}
            >
              <Switch />
            </Form.Item>
          )}
          <Form.Item name="note" label={tr('Notes', '备注')}>
            <Input.TextArea rows={2} placeholder={tr('e.g. Reduced from 15% to 14% starting 2025-04-01', '例如：2025-04-01 起由 15% 降至 14%')} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default TaxRateManage;
