import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Tabs,
} from 'antd';
import { CalculatorOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import request from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import {
  CHARGE_UNIT_LABEL,
  MAX_DISCOUNT_RATIO,
  MIN_DISCOUNT_RATIO,
  TIER_BASIS_LABEL,
  bandLabel,
} from './constants';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  IconFinance,
  V4Card,
  V4DataTable,
  V4FilterBar,
  V4KpiCard,
  V4StatusPill,
  type V4Column,
  type V4Tone,
} from '../../../components/v4';

interface Props {
  cardId: string | null;
  onClose: () => void;
  onChanged: () => void;
}

interface CustomerOpt {
  id: string;
  name: string;
}

const TYPE_TONE: Record<string, V4Tone> = {
  STORAGE: 'primary',
  FULFILLMENT: 'green',
  SHIPPING: 'chart2',
  EXTRA: 'amber',
};

const STATUS_TONE: Record<string, V4Tone> = {
  DRAFT: 'neutral',
  ACTIVE: 'green',
  ARCHIVED: 'amber',
};

const RateCardDetail: React.FC<Props> = ({ cardId, onClose, onChanged }) => {
  const { tr } = useI18n();
  const canWrite = useCan('rateCard.write');
  const [card, setCard] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [customers, setCustomers] = useState<CustomerOpt[]>([]);
  const [assignOpen, setAssignOpen] = useState(false);
  const [quote, setQuote] = useState<any>(null);
  const [quoting, setQuoting] = useState(false);
  const [assignForm] = Form.useForm();
  const [quoteForm] = Form.useForm();

  // Items tab state
  const [items, setItems] = useState<any[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [itemsPage, setItemsPage] = useState(1);
  const [itemsPageSize, setItemsPageSize] = useState(20);
  const [itemsTotal, setItemsTotal] = useState(0);
  const [itemCodeFilter, setItemCodeFilter] = useState('');
  const [itemZoneFilter, setItemZoneFilter] = useState('');

  // Zones tab state
  const [zones, setZones] = useState<any[]>([]);
  const [zonesLoading, setZonesLoading] = useState(false);
  const [zonesPage, setZonesPage] = useState(1);
  const [zonesPageSize, setZonesPageSize] = useState(20);
  const [zonesTotal, setZonesTotal] = useState(0);
  const [zoneOriginFilter, setZoneOriginFilter] = useState('');
  const [zoneCodeFilter, setZoneCodeFilter] = useState('');

  const load = useCallback(async () => {
    if (!cardId) return;
    setLoading(true);
    try {
      const res: any = await request.get(`/rate-cards/${cardId}`);
      setCard(res?.data ?? null);
    } finally {
      setLoading(false);
    }
  }, [cardId]);

  const fetchItems = useCallback(
    async (
      p = itemsPage,
      ps = itemsPageSize,
      code = itemCodeFilter,
      zone = itemZoneFilter,
    ) => {
      if (!cardId) return;
      setItemsLoading(true);
      try {
        const res: any = await request.get(`/rate-cards/${cardId}/items`, {
          params: {
            page: p,
            pageSize: ps,
            zone: zone.trim() || undefined,
            itemCode: code.trim() || undefined,
          },
        });
        setItems(res?.data ?? []);
        setItemsTotal(res?.pagination?.total ?? 0);
      } catch {
        setItems([]);
      } finally {
        setItemsLoading(false);
      }
    },
    [cardId, itemsPage, itemsPageSize, itemCodeFilter, itemZoneFilter],
  );

  const fetchZones = useCallback(
    async (
      p = zonesPage,
      ps = zonesPageSize,
      zone = zoneCodeFilter,
      origin = zoneOriginFilter,
    ) => {
      if (!cardId) return;
      setZonesLoading(true);
      try {
        const res: any = await request.get(`/rate-cards/${cardId}/zones`, {
          params: {
            page: p,
            pageSize: ps,
            zone: zone.trim() || undefined,
            origin: origin.trim() || undefined,
          },
        });
        setZones(res?.data ?? []);
        setZonesTotal(res?.pagination?.total ?? 0);
      } catch {
        setZones([]);
      } finally {
        setZonesLoading(false);
      }
    },
    [cardId, zonesPage, zonesPageSize, zoneCodeFilter, zoneOriginFilter],
  );

  useEffect(() => {
    void load();
    setQuote(null);
    setItemsPage(1);
    setItemCodeFilter('');
    setItemZoneFilter('');
    setZonesPage(1);
    setZoneOriginFilter('');
    setZoneCodeFilter('');
  }, [load]);

  useEffect(() => {
    if (!cardId) return;
    void fetchItems(itemsPage, itemsPageSize, itemCodeFilter, itemZoneFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId, itemsPage, itemsPageSize]);

  useEffect(() => {
    if (!cardId || card?.type !== 'SHIPPING') return;
    void fetchZones(zonesPage, zonesPageSize, zoneCodeFilter, zoneOriginFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId, card?.type, zonesPage, zonesPageSize]);

  useEffect(() => {
    if (!cardId) return;
    request
      .get('/customers', { params: { pageSize: 200 } })
      .then((res: any) => setCustomers((res?.data ?? []).map((c: any) => ({ id: c.id, name: c.name }))))
      .catch(() => {});
  }, [cardId]);

  const isShipping = card?.type === 'SHIPPING';
  const isDraft = card?.status === 'DRAFT';

  const typeLabel = (t: string) => {
    if (t === 'STORAGE') return tr('Storage', '仓储');
    if (t === 'FULFILLMENT') return tr('Fulfillment', '操作');
    if (t === 'SHIPPING') return tr('Shipping', '运费');
    if (t === 'EXTRA') return tr('Value-Added', '增值');
    return t;
  };

  const statusLabel = (s: string) => {
    if (s === 'DRAFT') return tr('Draft', '草稿');
    if (s === 'ACTIVE') return tr('Active', '已启用');
    if (s === 'ARCHIVED') return tr('Archived', '已归档');
    return s;
  };

  const itemColumns: V4Column<any>[] = [
    {
      key: 'itemName',
      title: tr('Fee Item', '费用项'),
      width: 200,
      render: (r) => r.itemName || r.itemCode || '—',
    },
    { key: 'itemCode', title: tr('Code', '编码'), dataIndex: 'itemCode', width: 150, mono: true },
    ...(isShipping
      ? [{ key: 'zone', title: tr('Zone', '分区'), dataIndex: 'zone', width: 100, mono: true } as V4Column<any>]
      : []),
    {
      key: 'tierBasis',
      title: tr('Tier Basis', '计费基准'),
      width: 120,
      render: (r) => TIER_BASIS_LABEL[r.tierBasis] ?? r.tierBasis,
    },
    {
      key: 'band',
      title: tr('Range', '区间'),
      width: 150,
      mono: true,
      render: (r) => (r.tierBasis === 'NONE' ? '—' : bandLabel(r.rangeStart, r.rangeEnd)),
    },
    {
      key: 'unitPrice',
      title: tr('Unit Price', '单价'),
      width: 130,
      align: 'right',
      render: (r) =>
        r.quoteOnRequest ? (
          <V4StatusPill label={tr('Quote on Request', '面议')} tone="amber" />
        ) : (
          <span className="v4-mono font-bold text-v4-heading">
            {Number(r.unitPrice).toLocaleString(undefined, { maximumFractionDigits: 4 })}
          </span>
        ),
    },
    {
      key: 'chargeUnit',
      title: tr('Unit', '单位'),
      width: 110,
      render: (r) => CHARGE_UNIT_LABEL[r.chargeUnit] ?? r.chargeUnit,
    },
    {
      key: 'minFee',
      title: tr('Min Fee', '最低收费'),
      width: 100,
      mono: true,
      render: (r) => (r.minFee === null ? '—' : Number(r.minFee)),
    },
    { key: 'note', title: tr('Notes', '备注'), dataIndex: 'note' },
  ];

  const zoneColumns: V4Column<any>[] = [
    {
      key: 'origin',
      title: tr('Origin Warehouse', '发货仓'),
      width: 150,
      render: (r) => r.origin || <span className="text-v4-muted">{tr('(Any)', '（不区分）')}</span>,
    },
    {
      key: 'destination',
      title: tr('Destination Postcode / Prefix', '目的地邮编/前缀'),
      dataIndex: 'destination',
      width: 200,
      mono: true,
    },
    { key: 'zone', title: tr('Zone', '计费分区'), dataIndex: 'zone', width: 140, mono: true },
  ];

  const lifecycle = async (action: 'activate' | 'archive') => {
    try {
      await request.put(`/rate-cards/${cardId}/${action}`);
      message.success(
        action === 'activate'
          ? tr('Rate card activated', '价卡已启用')
          : tr('Rate card archived', '价卡已归档'),
      );
      await load();
      onChanged();
    } catch {
      // interceptor surfaces reason (tier gaps, missing zones, etc.)
    }
  };

  const submitAssign = async () => {
    const v = await assignForm.validateFields();
    try {
      await request.post('/rate-cards/assign', { ...v, rateCardId: cardId });
      message.success(tr('Customer assigned', '已绑定客户'));
      setAssignOpen(false);
      assignForm.resetFields();
      await load();
    } catch {
      // interceptor surfaces error
    }
  };

  const unassign = async (customerId: string) => {
    await request.delete(`/rate-cards/assign/${customerId}/${cardId}`);
    message.success(tr('Customer unassigned', '已解除绑定'));
    await load();
  };

  const runQuote = async () => {
    setQuoting(true);
    try {
      const v = await quoteForm.validateFields();
      const res: any = await request.post('/rate-cards/quote', {
        ...v,
        type: card.type,
        carrier: card.carrier ?? undefined,
      });
      setQuote(res?.data ?? null);
    } catch {
      setQuote(null);
    } finally {
      setQuoting(false);
    }
  };

  const assignedIds = new Set((card?.customers ?? []).map((c: any) => c.customerId));

  return (
    <Drawer
      open={!!cardId}
      onClose={onClose}
      width={1080}
      destroyOnHidden
      loading={loading}
      title={
        card ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-v4-heading">{card.name}</span>
            <V4StatusPill label={typeLabel(card.type)} tone={TYPE_TONE[card.type] ?? 'neutral'} showDot={false} />
            <V4StatusPill label={statusLabel(card.status)} tone={STATUS_TONE[card.status] ?? 'neutral'} />
            {card.isDefault && <V4StatusPill label={tr('Default List Rate', '默认挂牌价')} tone="primary" showDot={false} />}
          </div>
        ) : (
          tr('Rate Card Details', '价卡详情')
        )
      }
      extra={
        card &&
        canWrite && (
          <Space>
            {card.status === 'DRAFT' && (
              <Popconfirm
                title={tr('Activating freezes prices permanently', '启用后价格即冻结')}
                description={tr(
                  'Tiers will be validated for continuity, no overlaps, and open top band. Future rate changes require a newer card.',
                  '启用会先校验梯度是否连续、无重叠、顶档开口。之后改价须新建一张生效日期更晚的价卡。',
                )}
                onConfirm={() => lifecycle('activate')}
              >
                <Button type="primary">{tr('Activate', '启用')}</Button>
              </Popconfirm>
            )}
            {card.status !== 'ARCHIVED' && (
              <Popconfirm
                title={tr('Archive this rate card?', '确认归档？')}
                description={tr(
                  'Archived cards cannot be re-activated or assigned to customers.',
                  '归档后不可再启用，也不能分配给客户。',
                )}
                onConfirm={() => lifecycle('archive')}
              >
                <Button danger>{tr('Archive', '归档')}</Button>
              </Popconfirm>
            )}
          </Space>
        )
      }
    >
      {!card ? (
        <Empty />
      ) : (
        <>
          <Descriptions size="small" bordered column={3} className="mb-4">
            <Descriptions.Item label={tr('Currency', '币种')}>
              <span className="v4-mono">{card.currency}</span>
            </Descriptions.Item>
            <Descriptions.Item label={tr('Carrier', '承运商')}>
              <span className="v4-mono">{card.carrier || '—'}</span>
            </Descriptions.Item>
            <Descriptions.Item label={tr('Effective From', '生效')}>
              <span className="v4-mono">{String(card.effectiveAt).slice(0, 10)}</span>
            </Descriptions.Item>
            <Descriptions.Item label={tr('Expires At', '失效')}>
              {card.expiredAt ? (
                <span className="v4-mono">{String(card.expiredAt).slice(0, 10)}</span>
              ) : (
                <span className="text-v4-muted">{tr('Ongoing', '长期有效')}</span>
              )}
            </Descriptions.Item>
            <Descriptions.Item label={tr('Items', '明细条数')}>
              <span className="v4-mono">{card.itemCount}</span>
            </Descriptions.Item>
            <Descriptions.Item label={tr('Zones', '分区行数')}>
              <span className="v4-mono">{card.zoneCount}</span>
            </Descriptions.Item>
            <Descriptions.Item label={tr('Notes', '备注')} span={3}>
              {card.note || '—'}
            </Descriptions.Item>
          </Descriptions>

          {isDraft && (
            <Alert
              type="info"
              showIcon
              className="mb-4"
              message={tr('Draft Status', '草稿状态')}
              description={tr(
                'Items can be freely edited while in Draft. Once activated, prices are frozen — create a newer effective card for future changes.',
                '草稿可以自由增删明细。一旦启用，价格即冻结——改价请新建一张生效日期更晚的价卡，而不是修改这一张。',
              )}
            />
          )}

          <Tabs
            items={[
              {
                key: 'items',
                label: tr(`Pricing Items (${card.itemCount})`, `计费明细 (${card.itemCount})`),
                children: (
                  <div className="space-y-3">
                    <V4FilterBar
                      searchValue={itemCodeFilter}
                      onSearchChange={setItemCodeFilter}
                      onSearchSubmit={() => {
                        setItemsPage(1);
                        void fetchItems(1, itemsPageSize, itemCodeFilter, itemZoneFilter);
                      }}
                      searchPlaceholder={tr('Filter by item code...', '按计费编码筛选…')}
                      onReset={() => {
                        setItemCodeFilter('');
                        setItemZoneFilter('');
                        setItemsPage(1);
                        void fetchItems(1, itemsPageSize, '', '');
                      }}
                      filters={
                        isShipping ? (
                          <input
                            type="text"
                            value={itemZoneFilter}
                            onChange={(e) => setItemZoneFilter(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                setItemsPage(1);
                                void fetchItems(1, itemsPageSize, itemCodeFilter, itemZoneFilter);
                              }
                            }}
                            placeholder={tr('Zone', '分区')}
                            className="v4-input w-[140px]"
                          />
                        ) : undefined
                      }
                    />
                    <V4DataTable<any>
                      columns={itemColumns}
                      dataSource={items}
                      rowKey="id"
                      loading={itemsLoading}
                      pagination={{
                        current: itemsPage,
                        pageSize: itemsPageSize,
                        total: itemsTotal,
                        onChange: (p, ps) => {
                          setItemsPage(p);
                          setItemsPageSize(ps);
                        },
                      }}
                    />
                  </div>
                ),
              },
              ...(isShipping
                ? [
                    {
                      key: 'zones',
                      label: tr(`Zone Table (${card.zoneCount})`, `分区表 (${card.zoneCount})`),
                      children: (
                        <div className="space-y-3">
                          <Alert
                            type="info"
                            showIcon
                            message={tr(
                              'The same postcode may map to different zones per origin warehouse',
                              '同一邮编，不同发货仓可能落在不同分区',
                            )}
                            description={tr(
                              'Quoting uses longest-prefix matching: V6B takes precedence over V6, and V6 over V.',
                              '询价时按「最长前缀」匹配：V6B 优先于 V6，V6 优先于 V。',
                            )}
                          />
                          <V4FilterBar
                            searchValue={zoneCodeFilter}
                            onSearchChange={setZoneCodeFilter}
                            onSearchSubmit={() => {
                              setZonesPage(1);
                              void fetchZones(1, zonesPageSize, zoneCodeFilter, zoneOriginFilter);
                            }}
                            searchPlaceholder={tr('Filter by zone...', '按计费分区筛选…')}
                            onReset={() => {
                              setZoneCodeFilter('');
                              setZoneOriginFilter('');
                              setZonesPage(1);
                              void fetchZones(1, zonesPageSize, '', '');
                            }}
                            filters={
                              <input
                                type="text"
                                value={zoneOriginFilter}
                                onChange={(e) => setZoneOriginFilter(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    setZonesPage(1);
                                    void fetchZones(1, zonesPageSize, zoneCodeFilter, zoneOriginFilter);
                                  }
                                }}
                                placeholder={tr('Origin warehouse', '发货仓')}
                                className="v4-input w-[180px]"
                              />
                            }
                          />
                          <V4DataTable<any>
                            columns={zoneColumns}
                            dataSource={zones}
                            rowKey="id"
                            loading={zonesLoading}
                            pagination={{
                              current: zonesPage,
                              pageSize: zonesPageSize,
                              total: zonesTotal,
                              onChange: (p, ps) => {
                                setZonesPage(p);
                                setZonesPageSize(ps);
                              },
                            }}
                          />
                        </div>
                      ),
                    },
                  ]
                : []),
              {
                key: 'customers',
                label: tr(
                  `Assigned Customers (${card.customers?.length ?? 0})`,
                  `客户绑定 (${card.customers?.length ?? 0})`,
                ),
                children: (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        type="primary"
                        icon={<PlusOutlined />}
                        disabled={!canWrite || card.status === 'ARCHIVED'}
                        onClick={() => setAssignOpen(true)}
                      >
                        {tr('Assign Customer', '绑定客户')}
                      </Button>
                      <span className="text-[12px] text-v4-muted">
                        {tr(
                          'Higher priority wins when a customer matches multiple cards; discount applies only to this assignment.',
                          '同一客户匹配到多张卡时，优先级高者胜出；折扣系数按「绑定关系」生效，不影响该客户的其他价卡',
                        )}
                      </span>
                    </div>
                    <V4DataTable<any>
                      columns={[
                        { key: 'customerName', title: tr('Customer', '客户'), dataIndex: 'customerName', width: 220 },
                        {
                          key: 'customerCode',
                          title: tr('Code', '客户编码'),
                          dataIndex: 'customerCode',
                          width: 160,
                          mono: true,
                        },
                        {
                          key: 'priority',
                          title: tr('Priority', '优先级'),
                          dataIndex: 'priority',
                          width: 100,
                          mono: true,
                        },
                        {
                          key: 'discountRatio',
                          title: tr('Discount', '折扣系数'),
                          width: 180,
                          render: (r) =>
                            Number(r.discountRatio) === 1 ? (
                              <V4StatusPill label={tr('Standard', '标准价')} tone="neutral" showDot={false} />
                            ) : (
                              <V4StatusPill
                                label={tr(
                                  `${Number(r.discountRatio)} (${Math.round((1 - Number(r.discountRatio)) * 100)}% off)`,
                                  `${Number(r.discountRatio)}（${Math.round((1 - Number(r.discountRatio)) * 100)}% 折让）`,
                                )}
                                tone="amber"
                                showDot={false}
                              />
                            ),
                        },
                        {
                          key: 'action',
                          title: tr('Action', '操作'),
                          width: 90,
                          align: 'right',
                          render: (r) => (
                            <Popconfirm
                              title={tr('Unassign customer?', '解除绑定？')}
                              onConfirm={() => unassign(r.customerId)}
                            >
                              <Button
                                size="small"
                                danger
                                type="text"
                                icon={<DeleteOutlined />}
                                disabled={!canWrite}
                              />
                            </Popconfirm>
                          ),
                        },
                      ]}
                      dataSource={card.customers ?? []}
                      rowKey="customerId"
                      pagination={false}
                    />
                  </div>
                ),
              },
              {
                key: 'quote',
                label: tr('Quote Tester', '询价试算'),
                children: (
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                    <div className="lg:col-span-5">
                      <Form form={quoteForm} name="quote" layout="vertical">
                        <Form.Item
                          label={tr('Customer', '客户')}
                          name="customerId"
                          extra={tr('Leave blank to use default list rate', '留空则按默认挂牌价计算')}
                        >
                          <Select
                            allowClear
                            showSearch
                            optionFilterProp="label"
                            placeholder={tr('(Optional)', '（不指定客户）')}
                            options={customers.map((c) => ({ value: c.id, label: c.name }))}
                          />
                        </Form.Item>
                        {isShipping && (
                          <>
                            <Form.Item
                              label={tr('Destination Postcode', '目的地邮编')}
                              name="destination"
                              rules={[
                                {
                                  required: true,
                                  message: tr('Postcode is required for shipping', '运费必须填邮编'),
                                },
                              ]}
                            >
                              <Input placeholder={tr('e.g. V6B 1A1', '例如 V6B 1A1')} />
                            </Form.Item>
                            <Form.Item
                              label={tr('Origin Warehouse', '发货仓')}
                              name="origin"
                              extra={tr('Required when zone table distinguishes origins', '分区表按发货仓区分时必填')}
                            >
                              <Input placeholder={tr('e.g. Toronto', '例如 多伦多')} />
                            </Form.Item>
                          </>
                        )}
                        <Form.Item
                          label={tr('Item Code', '计费编码')}
                          name="itemCode"
                          extra={tr('Specify when multiple items exist, e.g. CPC_RETURN', '多个计费项时用于指定，如 CPC_RETURN')}
                        >
                          <Input placeholder={tr('Optional', '可留空')} />
                        </Form.Item>
                        <Form.Item
                          label={tr('Tier Value', '计费数值')}
                          name="value"
                          extra={tr('Tier lookup basis: weight in kg, age in days', '分档依据：重量填 kg、库龄填天数')}
                        >
                          <InputNumber style={{ width: '100%' }} min={0} placeholder={tr('e.g. 2.5', '例如 2.5')} />
                        </Form.Item>
                        <Form.Item
                          label={tr('Quantity', '数量')}
                          name="quantity"
                          extra={tr('Defaults to 1 if blank', '留空按 1 计')}
                        >
                          <InputNumber style={{ width: '100%' }} min={0} />
                        </Form.Item>
                        <Button
                          type="primary"
                          icon={<CalculatorOutlined />}
                          loading={quoting}
                          onClick={runQuote}
                          block
                        >
                          {tr('Calculate Quote', '试算')}
                        </Button>
                      </Form>
                    </div>
                    <div className="lg:col-span-7">
                      {!quote ? (
                        <V4Card>
                          <Empty description={tr('Enter criteria on the left and click Calculate', '填写左侧条件后点击「试算」')} />
                        </V4Card>
                      ) : (
                        <V4Card>
                          {quote.quoteOnRequest ? (
                            <Alert
                              type="warning"
                              showIcon
                              className="mb-4"
                              message={tr('Quote on Request', '该项为面议价')}
                              description={
                                quote.message ||
                                tr('Manual quote required — never billed as 0', '需人工报价，系统不会按 0 计费')
                              }
                            />
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
                              <V4KpiCard
                                icon={<IconFinance size={20} />}
                                tone="primary"
                                label={tr('Receivable Amount', '应收金额')}
                                value={`${quote.currency ?? ''} ${Number(quote.amount ?? 0).toFixed(2)}`.trim()}
                              />
                              <V4KpiCard
                                icon={<IconFinance size={20} />}
                                tone="neutral"
                                label={tr('List Amount', '标准价金额')}
                                value={
                                  <span
                                    style={{
                                      textDecoration:
                                        Number(quote.discountRatio) === 1 ? 'none' : 'line-through',
                                    }}
                                  >
                                    {Number(quote.listAmount ?? 0).toFixed(2)}
                                  </span>
                                }
                              />
                            </div>
                          )}
                          <Descriptions size="small" column={2} bordered>
                            <Descriptions.Item label={tr('Matched Card', '命中价卡')} span={2}>
                              {quote.rateCardName}
                            </Descriptions.Item>
                            <Descriptions.Item label={tr('Source', '来源')}>
                              {quote.source === 'CUSTOMER' ? (
                                <V4StatusPill label={tr('Customer Assigned', '客户专属')} tone="primary" />
                              ) : (
                                <V4StatusPill label={tr('Default List Rate', '默认挂牌价')} tone="neutral" />
                              )}
                            </Descriptions.Item>
                            <Descriptions.Item label={tr('Discount Ratio', '折扣系数')}>
                              {Number(quote.discountRatio) === 1 ? tr('Standard', '标准价') : `${quote.discountRatio}`}
                            </Descriptions.Item>
                            {quote.zone && (
                              <Descriptions.Item label={tr('Zone', '计费分区')} span={2}>
                                <span className="v4-mono">{quote.zone}</span>
                              </Descriptions.Item>
                            )}
                            <Descriptions.Item label={tr('Matched Range', '命中区间')}>
                              <span className="v4-mono">
                                {quote.tierBasis === 'NONE'
                                  ? tr('Flat', '不分档')
                                  : bandLabel(quote.rangeStart, quote.rangeEnd)}
                              </span>
                            </Descriptions.Item>
                            <Descriptions.Item label={tr('Unit', '计费单位')}>
                              {CHARGE_UNIT_LABEL[quote.chargeUnit] ?? quote.chargeUnit}
                            </Descriptions.Item>
                            <Descriptions.Item label={tr('Unit Price', '单价')}>
                              <span className="v4-mono">{quote.unitPrice ?? '—'}</span>
                            </Descriptions.Item>
                            <Descriptions.Item label={tr('List Unit Price', '标准单价')}>
                              <span className="v4-mono">{quote.listUnitPrice ?? '—'}</span>
                            </Descriptions.Item>
                            {quote.minFeeApplied && (
                              <Descriptions.Item label={tr('Notice', '提示')} span={2}>
                                <div className="flex flex-wrap items-center gap-2">
                                  <V4StatusPill label={tr('Minimum Fee Applied', '已按最低收费计')} tone="amber" />
                                  <span className="text-[12px] text-v4-muted">
                                    {tr('Minimum fee is not discounted', '最低收费不参与折扣')}
                                  </span>
                                </div>
                              </Descriptions.Item>
                            )}
                            {quote.note && (
                              <Descriptions.Item label={tr('Notes', '备注')} span={2}>
                                {quote.note}
                              </Descriptions.Item>
                            )}
                          </Descriptions>
                        </V4Card>
                      )}
                    </div>
                  </div>
                ),
              },
            ]}
          />

          <Modal
            title={tr('Assign Customer to Rate Card', '绑定客户到此价卡')}
            open={assignOpen}
            onCancel={() => setAssignOpen(false)}
            onOk={submitAssign}
            destroyOnHidden
            okText={tr('Assign', '绑定')}
            cancelText={tr('Cancel', '取消')}
          >
            <Form
              form={assignForm}
              name="assign"
              layout="vertical"
              initialValues={{ priority: 0, discountRatio: 1 }}
            >
              <Form.Item
                label={tr('Customer', '客户')}
                name="customerId"
                rules={[{ required: true, message: tr('Please select a customer', '请选择客户') }]}
              >
                <Select
                  showSearch
                  optionFilterProp="label"
                  placeholder={tr('Select customer', '选择客户')}
                  options={customers.map((c) => ({
                    value: c.id,
                    label: c.name,
                    disabled: assignedIds.has(c.id),
                  }))}
                />
              </Form.Item>
              <Form.Item
                label={tr('Priority', '优先级')}
                name="priority"
                extra={tr('Higher number wins when multiple cards match', '同一客户匹配到多张卡时，数值大的胜出')}
              >
                <InputNumber style={{ width: '100%' }} />
              </Form.Item>
              <Form.Item
                label={tr('Discount Ratio', '折扣系数')}
                name="discountRatio"
                rules={[
                  {
                    required: true,
                    type: 'number',
                    min: MIN_DISCOUNT_RATIO,
                    max: MAX_DISCOUNT_RATIO,
                    message: tr(
                      `Discount ratio must be between ${MIN_DISCOUNT_RATIO} and ${MAX_DISCOUNT_RATIO}`,
                      `折扣系数必须在 ${MIN_DISCOUNT_RATIO} – ${MAX_DISCOUNT_RATIO} 之间`,
                    ),
                  },
                ]}
                extra={tr(
                  `1 = standard price, ${MIN_DISCOUNT_RATIO} = floor (up to ${Math.round((1 - MIN_DISCOUNT_RATIO) * 100)}% discount). Out-of-range values are rejected.`,
                  `1 = 标准价，${MIN_DISCOUNT_RATIO} = 下限（最多 ${Math.round((1 - MIN_DISCOUNT_RATIO) * 100)}% 折让）。超出范围会被拒绝，不会被自动夹到边界。`,
                )}
              >
                <InputNumber
                  style={{ width: '100%' }}
                  step={0.01}
                  min={MIN_DISCOUNT_RATIO}
                  max={MAX_DISCOUNT_RATIO}
                />
              </Form.Item>
            </Form>
          </Modal>
        </>
      )}
    </Drawer>
  );
};

export default RateCardDetail;
