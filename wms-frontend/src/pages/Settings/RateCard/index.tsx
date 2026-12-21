import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, DatePicker, Form, Input, InputNumber, Modal, Select, Space, Switch } from 'antd';
import { useNavigate } from 'react-router-dom';
import request from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import RateCardDetail from './Detail';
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

interface RateCardRow {
  id: string;
  name: string;
  type: string;
  cardRole?: 'SELL' | 'COST';
  carrier: string | null;
  currency: string;
  dimDivisor?: number;
  dimExemptionRatio?: number | string | null;
  isDefault: boolean;
  status: string;
  effectiveAt: string;
  expiredAt: string | null;
  itemCount: number;
  zoneCount: number;
  customerCount: number;
}

const TYPE_TONE: Record<string, V4Tone> = {
  STORAGE: 'primary',
  FULFILLMENT: 'green',
  SHIPPING: 'chart2',
  EXTRA: 'amber',
};

const STATUS_TONE: Record<string, V4Tone> = {
  DRAFT: 'neutral',
  PENDING_REVIEW: 'primary',
  REJECTED: 'red',
  ACTIVE: 'green',
  ARCHIVED: 'amber',
};

const RateCardManage: React.FC = () => {
  const { tr } = useI18n();
  const navigate = useNavigate();
  const canWrite = useCan('rateCard.write');

  const [rows, setRows] = useState<RateCardRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);

  const [typeFilter, setTypeFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [carrierFilter, setCarrierFilter] = useState('');

  const [detailId, setDetailId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [rejectCard, setRejectCard] = useState<RateCardRow | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();
  const type = Form.useWatch('type', form);

  const fetchList = useCallback(
    async (p = page, ps = pageSize, t = typeFilter, st = statusFilter, car = carrierFilter, rl = roleFilter) => {
      setLoading(true);
      try {
        const res: any = await request.get('/rate-cards', {
          params: {
            page: p,
            pageSize: ps,
            type: t || undefined,
            cardRole: rl || undefined,
            status: st || undefined,
            carrier: car.trim() || undefined,
          },
        });
        const data: RateCardRow[] = res?.data ?? [];
        setRows(data);
        setTotal(res?.pagination?.total ?? data.length);
      } catch {
        setRows([]);
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, typeFilter, statusFilter, carrierFilter, roleFilter],
  );

  useEffect(() => {
    void fetchList(page, pageSize, typeFilter, statusFilter, carrierFilter, roleFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, typeFilter, statusFilter, roleFilter]);

  const handleSearch = () => {
    setPage(1);
    void fetchList(1, pageSize, typeFilter, statusFilter, carrierFilter, roleFilter);
  };

  const handleReset = () => {
    setTypeFilter('');
    setRoleFilter('');
    setStatusFilter('');
    setCarrierFilter('');
    setPage(1);
    void fetchList(1, pageSize, '', '', '', '');
  };

  const submit = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      const res: any = await request.post('/rate-cards', {
        ...v,
        effectiveAt: v.effectiveAt?.toISOString(),
        expiredAt: v.expiredAt ? v.expiredAt.toISOString() : undefined,
      });
      message.success(tr('Rate card created as draft', '价卡已创建为草稿'));
      setCreateOpen(false);
      form.resetFields();
      void fetchList();
      setDetailId(res?.data?.id ?? null);
    } catch {
      // request.ts interceptor surfaces errors
    } finally {
      setSaving(false);
    }
  };

  const typeLabel = (t: string) => {
    if (t === 'STORAGE') return tr('Storage', '仓储');
    if (t === 'FULFILLMENT') return tr('Fulfillment', '操作');
    if (t === 'SHIPPING') return tr('Shipping', '运费');
    if (t === 'EXTRA') return tr('Value-Added', '增值');
    return t;
  };

  const statusLabel = (s: string) => {
    if (s === 'DRAFT') return tr('Draft', '草稿');
    if (s === 'PENDING_REVIEW') return tr('Pending Review', '待审核');
    if (s === 'REJECTED') return tr('Rejected', '已驳回');
    if (s === 'ACTIVE') return tr('Active', '已启用');
    if (s === 'ARCHIVED') return tr('Archived', '已归档');
    return s;
  };

  const handleSubmitReview = async (id: string) => {
    await request.post(`/rate-cards/${id}/submit-review`, {});
    message.success(tr('Submitted for finance review', '已提交财务审核'));
    void fetchList();
  };

  const handleApproveCard = async (id: string) => {
    await request.post(`/rate-cards/${id}/approve`, {});
    message.success(tr('Rate card approved & activated', '价卡已审核通过并启用'));
    void fetchList();
  };

  const handleRejectCard = async () => {
    if (!rejectCard) return;
    await request.post(`/rate-cards/${rejectCard.id}/reject`, { reason: rejectReason.trim() || tr('Review rejected', '审核未通过') });
    message.success(tr('Rate card rejected', '价卡已驳回'));
    setRejectCard(null);
    setRejectReason('');
    void fetchList();
  };

  const handleReturnDraft = async (id: string) => {
    await request.post(`/rate-cards/${id}/return-draft`, {});
    message.success(tr('Returned to draft', '已退回草稿状态'));
    void fetchList();
  };

  const columns: V4Column<RateCardRow>[] = [
    {
      key: 'name',
      title: tr('Rate Card Name', '价卡名称'),
      width: 240,
      render: (r) => (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setDetailId(r.id)}
            className="border-0 bg-transparent p-0 text-left font-semibold text-v4-primary hover:underline cursor-pointer"
          >
            {r.name}
          </button>
          {r.isDefault && <V4StatusPill label={tr('Default', '默认')} tone="primary" showDot={false} />}
        </div>
      ),
    },
    {
      key: 'type',
      title: tr('Type & Role', '类型 / 角色'),
      width: 175,
      render: (r) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <V4StatusPill label={typeLabel(r.type)} tone={TYPE_TONE[r.type] ?? 'neutral'} showDot={false} />
          <V4StatusPill
            label={r.cardRole === 'COST' ? tr('Cost', '底价卡') : tr('Sell', '报价卡')}
            tone={r.cardRole === 'COST' ? 'amber' : 'neutral'}
            showDot={false}
          />
        </div>
      ),
    },
    {
      key: 'dimDivisor',
      title: tr('DIM Rule', '体积重规则'),
      width: 120,
      mono: true,
      render: (r) => (
        <span className="v4-mono text-[12px]">
          /{r.dimDivisor ?? 5000}
          {r.dimExemptionRatio ? ` · ≤${Number(r.dimExemptionRatio)}x` : ''}
        </span>
      ),
    },
    {
      key: 'carrier',
      title: tr('Carrier', '承运商'),
      width: 130,
      mono: true,
      render: (r) => r.carrier || '—',
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      width: 115,
      render: (r) => <V4StatusPill label={statusLabel(r.status)} tone={STATUS_TONE[r.status] ?? 'neutral'} />,
    },
    { key: 'currency', title: tr('Currency', '币种'), dataIndex: 'currency', width: 85, mono: true },
    {
      key: 'effective',
      title: tr('Validity Window', '有效期'),
      width: 215,
      mono: true,
      render: (r) => (
        <span className="v4-mono text-[12px]">
          {String(r.effectiveAt).slice(0, 10)} →{' '}
          {r.expiredAt ? (
            String(r.expiredAt).slice(0, 10)
          ) : (
            <span className="text-v4-muted">{tr('Ongoing', '长期')}</span>
          )}
        </span>
      ),
    },
    { key: 'itemCount', title: tr('Items', '明细'), dataIndex: 'itemCount', width: 85, align: 'right', mono: true },
    {
      key: 'zoneCount',
      title: tr('Zones', '分区'),
      width: 90,
      align: 'right',
      mono: true,
      render: (r) => (r.zoneCount ? r.zoneCount.toLocaleString() : '—'),
    },
    {
      key: 'customerCount',
      title: tr('Customers', '绑定客户'),
      dataIndex: 'customerCount',
      width: 95,
      align: 'right',
      mono: true,
    },
    {
      key: 'reviewActions',
      title: tr('Review Flow', '审批流转'),
      width: 190,
      render: (r) => (
        <Space size={4}>
          {r.status === 'DRAFT' && (
            <Button size="small" type="link" onClick={() => void handleSubmitReview(r.id)}>
              {tr('Submit Review', '提交审核')}
            </Button>
          )}
          {r.status === 'PENDING_REVIEW' && canWrite && (
            <>
              <Button size="small" type="primary" onClick={() => void handleApproveCard(r.id)}>
                {tr('Approve', '通过')}
              </Button>
              <Button
                size="small"
                danger
                onClick={() => {
                  setRejectCard(r);
                  setRejectReason('');
                }}
              >
                {tr('Reject', '驳回')}
              </Button>
            </>
          )}
          {r.status === 'REJECTED' && canWrite && (
            <Button size="small" type="link" onClick={() => void handleReturnDraft(r.id)}>
              {tr('Re-Draft', '转草稿修改')}
            </Button>
          )}
        </Space>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Rate Cards', '价卡管理')}
        subtitle={tr(
          'Versioned pricing schedules for storage, fulfillment, shipping, and value-added services',
          '仓储 / 操作 / 运费 / 增值服务的计费价目，按生效日期分版本',
        )}
        extra={
          <Space>
            <button
              type="button"
              onClick={() => navigate('/finance/carrier-reconcile')}
              className="v4-btn-ghost"
            >
              <span>{tr('Carrier Bill Audit', '尾程核销与毛利审计')}</span>
            </button>
            <button
              type="button"
              disabled={!canWrite}
              onClick={() => setCreateOpen(true)}
              className="v4-btn-primary"
            >
              <IconPlus />
              <span>{tr('New Rate Card', '新建价卡')}</span>
            </button>
          </Space>
        }
      />

      <Alert
        type="info"
        showIcon
        message={tr('Rate cards are versioned and frozen once activated', '价格按版本管理，启用后即冻结')}
        description={tr(
          'Activating a rate card validates continuous, non-overlapping tiers with an open top band. Once active, prices are immutable — create a newer version and archive the old card so historical bills stay reproducible.',
          '启用一张价卡会先校验其梯度是否连续、无重叠、顶档开口；通过后价格不可再改。调价请新建一张生效日期更晚的价卡，旧卡归档——这样历史账单仍能按当时的价格重算。',
        )}
      />

      <V4Card title={tr('Rate Card Catalog', '价卡列表')}>
        <V4FilterBar
          className="mb-4"
          searchValue={carrierFilter}
          onSearchChange={setCarrierFilter}
          onSearchSubmit={handleSearch}
          searchPlaceholder={tr('Filter by carrier (e.g. CANADAPOST)', '按承运商筛选（如 CANADAPOST）')}
          onReset={handleReset}
          onRefresh={() => void fetchList()}
          loading={loading}
          filters={
            <>
              <select
                aria-label={tr('Rate card type', '价卡类型')}
                value={typeFilter}
                onChange={(e) => {
                  setTypeFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select"
              >
                <option value="">{tr('All Types', '全部类型')}</option>
                <option value="STORAGE">{tr('Storage', '仓储')}</option>
                <option value="FULFILLMENT">{tr('Fulfillment', '操作')}</option>
                <option value="SHIPPING">{tr('Shipping', '运费')}</option>
                <option value="EXTRA">{tr('Value-Added', '增值')}</option>
              </select>
              <select
                aria-label={tr('Rate card role', '价卡角色')}
                value={roleFilter}
                onChange={(e) => {
                  setRoleFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select"
              >
                <option value="">{tr('All Roles', '全部角色')}</option>
                <option value="SELL">{tr('Sell (Customer)', '货主报价卡')}</option>
                <option value="COST">{tr('Cost (Carrier)', '物流商底价卡')}</option>
              </select>
              <select
                aria-label={tr('Rate card status', '状态')}
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select"
              >
                <option value="">{tr('All Statuses', '全部状态')}</option>
                <option value="DRAFT">{tr('Draft', '草稿')}</option>
                <option value="PENDING_REVIEW">{tr('Pending Review', '待审核')}</option>
                <option value="REJECTED">{tr('Rejected', '已驳回')}</option>
                <option value="ACTIVE">{tr('Active', '已启用')}</option>
                <option value="ARCHIVED">{tr('Archived', '已归档')}</option>
              </select>
            </>
          }
        />

        <V4DataTable<RateCardRow>
          columns={columns}
          dataSource={rows}
          rowKey="id"
          loading={loading}
          onRowClick={(r) => setDetailId(r.id)}
          rowActions={(r) => [
            {
              key: 'view',
              label: tr('View Details', '查看'),
              onClick: () => setDetailId(r.id),
            },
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

      <RateCardDetail
        cardId={detailId}
        onClose={() => setDetailId(null)}
        onChanged={() => void fetchList()}
      />

      <Modal
        title={tr('New Rate Card', '新建价卡')}
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={submit}
        confirmLoading={saving}
        destroyOnHidden
        okText={tr('Create Draft', '创建草稿')}
        cancelText={tr('Cancel', '取消')}
      >
        <Alert
          type="info"
          showIcon
          className="mb-4"
          message={tr('Created in Draft status', '创建的是草稿')}
          description={tr(
            'New cards start as Draft so line items can be added afterwards. Large shipping tables should be loaded via import scripts rather than entered manually.',
            '新卡以草稿状态建立，明细可随后补充；批量价目（尤其是运费的成千上万条）由导入脚本写入，不建议手工录入。',
          )}
        />
        <Form form={form} layout="vertical" initialValues={{ currency: 'CAD', cardRole: 'SELL', dimDivisor: 5000, isDefault: false }}>
          <Form.Item
            label={tr('Rate Card Name', '价卡名称')}
            name="name"
            rules={[{ required: true, message: tr('Please enter rate card name', '请填写价卡名称') }]}
          >
            <Input placeholder={tr('e.g. Canada Post Expedited 2026H2', '例如：加拿大邮政 Expedited 2026H2')} />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item
              label={tr('Type', '类型')}
              name="type"
              rules={[{ required: true, message: tr('Please select type', '请选择类型') }]}
            >
              <Select
                options={[
                  { value: 'STORAGE', label: tr('Storage', '仓储') },
                  { value: 'FULFILLMENT', label: tr('Fulfillment', '操作') },
                  { value: 'SHIPPING', label: tr('Shipping', '运费') },
                  { value: 'EXTRA', label: tr('Value-Added', '增值服务') },
                ]}
              />
            </Form.Item>
            <Form.Item label={tr('Card Role', '价卡角色')} name="cardRole">
              <Select
                options={[
                  { value: 'SELL', label: tr('Sell (Customer Quote)', '货主报价卡 (SELL)') },
                  { value: 'COST', label: tr('Cost (Carrier Bottom)', '物流商底价卡 (COST)') },
                ]}
              />
            </Form.Item>
          </div>
          {type === 'SHIPPING' && (
            <Form.Item
              label={tr('Carrier', '承运商')}
              name="carrier"
              rules={[{ required: true, message: tr('Shipping cards require a carrier', '运费价卡必须指定承运商') }]}
            >
              <Input placeholder={tr('e.g. CANADAPOST', '例如 CANADAPOST')} />
            </Form.Item>
          )}
          <div className="grid grid-cols-4 gap-3">
            <Form.Item label={tr('Currency', '币种')} name="currency" rules={[{ required: true }]}>
              <Input />
            </Form.Item>
            <Form.Item label={tr('Unit System', '度量衡')} name="unitSystem">
              <Select
                options={[
                  { value: 'METRIC', label: tr('Metric (kg/cm/CBM)', '公制 (kg/cm/CBM)') },
                  { value: 'IMPERIAL', label: tr('Imperial (lb/oz/in/cu.ft)', '英制 (lb/oz/in/cu.ft)') },
                ]}
              />
            </Form.Item>
            <Form.Item
              label={tr('DIM Divisor', '体积重除数')}
              name="dimDivisor"
              tooltip={tr('5000/6000 Metric; 139/166 Imperial', '公制默认 5000/6000；美制默认 139/166')}
            >
              <InputNumber min={100} max={100000} precision={0} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item
              label={tr('DIM Exemption Ratio', '免泡比阈值')}
              name="dimExemptionRatio"
              tooltip={tr('If volWeight <= actualWeight * ratio, bill actual weight', '如填 1.5：体积重 ≤ 实重 × 1.5 时免计泡')}
            >
              <InputNumber min={1} max={20} step={0.1} precision={2} style={{ width: '100%' }} placeholder="—" />
            </Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item
              label={tr('Peak Season Months (Storage)', '旺季月份（仓储价卡）')}
              name="peakSeasonMonths"
              tooltip={tr('Comma-separated months, e.g. 10,11,12', '逗号分隔月份，如 10,11,12')}
            >
              <Input placeholder="10,11,12" />
            </Form.Item>
            <Form.Item
              label={tr('Peak Rent Multiplier', '旺季仓租乘数')}
              name="peakMultiplier"
              tooltip={tr('Storage unit price multiplier during peak months, e.g. 1.5', '旺季期间仓储单价乘数，如 1.50')}
            >
              <InputNumber min={1} max={10} step={0.1} precision={2} style={{ width: '100%' }} placeholder="1.50" />
            </Form.Item>
          </div>
          <Form.Item
            label={tr('Effective From', '生效日期')}
            name="effectiveAt"
            rules={[{ required: true, message: tr('Please select effective date', '请选择生效日期') }]}
          >
            <DatePicker style={{ width: '100%' }} showTime />
          </Form.Item>
          <Form.Item
            label={tr('Expires At', '失效日期')}
            name="expiredAt"
            extra={tr(
              'Leave blank for ongoing validity until superseded by a newer card',
              '留空表示长期有效，直到有更晚生效的版本取代',
            )}
          >
            <DatePicker style={{ width: '100%' }} showTime />
          </Form.Item>
          <Form.Item
            label={tr('Set as Default List Rate', '设为默认挂牌价')}
            name="isDefault"
            valuePropName="checked"
            extra={tr(
              'Used for customers without a dedicated card; default cards do not apply contract discounts',
              '未单独绑定价卡的客户按默认卡计费；默认卡不参与合同折扣，恒按标准价',
            )}
          >
            <Switch />
          </Form.Item>
          <Form.Item label={tr('Notes', '备注')} name="note">
            <Input.TextArea rows={2} />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title={tr('Reject Rate Card', '驳回价卡审核')}
        open={Boolean(rejectCard)}
        onOk={handleRejectCard}
        onCancel={() => setRejectCard(null)}
      >
        <Input.TextArea
          rows={3}
          value={rejectReason}
          onChange={(e) => setRejectReason(e.target.value)}
          placeholder={tr('Enter rejection reason / price adjustment notes...', '请输入驳回原因或调价意见…')}
        />
      </Modal>
    </div>
  );
};

export default RateCardManage;
