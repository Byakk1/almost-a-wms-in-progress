import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Divider,
  Empty,
  Form,
  Input,
  InputNumber,
  Select,
} from 'antd';
import { CalculatorOutlined, ReloadOutlined, RocketOutlined, TruckOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import request from '../../utils/request';
import { useI18n } from '../../i18n';
import {
  IconFinance,
  IconTransit,
  IconWarehouse,
  V4Card,
  V4DataTable,
  V4KpiCard,
  V4PageHeader,
  V4StatusPill,
  type V4Column,
} from '../../components/v4';

// Freight Calculator — driven entirely by POST /fee/calculate against active rate cards.
// Fuel / remote / residential percentage surcharges are pass-through per carrier bill
// and not fabricated here. Storage & handling are quoted in Settings > Rate Cards.

interface CarrierOpt {
  carrier: string;
  cardName: string;
}

interface CustomerOpt {
  id: string;
  name: string;
}

interface FeeRow {
  item: string;
  basis: string;
  unitPrice: number | null;
  amount: number | null;
  note?: string;
}

const FeeCalculator: React.FC = () => {
  const { tr } = useI18n();
  const navigate = useNavigate();
  const [form] = Form.useForm();
  const [carriers, setCarriers] = useState<CarrierOpt[]>([]);
  const [customers, setCustomers] = useState<CustomerOpt[]>([]);
  const [origins, setOrigins] = useState<string[]>([]);
  const [result, setResult] = useState<any>(null);
  const [calculating, setCalculating] = useState(false);
  const carrier = Form.useWatch('carrier', form);

  // Carrier list is derived from ACTIVE shipping rate cards.
  useEffect(() => {
    request
      .get('/rate-cards', { params: { type: 'SHIPPING', status: 'ACTIVE', pageSize: 100 } })
      .then((res: any) =>
        setCarriers(
          (res?.data ?? [])
            .filter((c: any) => c.carrier)
            .map((c: any) => ({ carrier: c.carrier, cardName: c.name })),
        ),
      )
      .catch(() => {});
    request
      .get('/customers', { params: { pageSize: 200 } })
      .then((res: any) => setCustomers((res?.data ?? []).map((c: any) => ({ id: c.id, name: c.name }))))
      .catch(() => {});
  }, []);

  // Origins come from the selected carrier's zone table.
  useEffect(() => {
    setOrigins([]);
    form.setFieldValue('origin', undefined);
    if (!carrier) return;
    const card = carriers.find((c) => c.carrier === carrier);
    if (!card) return;
    request
      .get('/rate-cards', { params: { type: 'SHIPPING', status: 'ACTIVE', carrier, pageSize: 1 } })
      .then((res: any) => {
        const id = res?.data?.[0]?.id;
        if (!id) return;
        return request.get(`/rate-cards/${id}/zones`, { params: { pageSize: 500 } }).then((z: any) => {
          const set = new Set<string>();
          (z?.data ?? []).forEach((r: any) => {
            if (r.origin) set.add(r.origin);
          });
          setOrigins([...set]);
        });
      })
      .catch(() => {});
  }, [carrier, carriers, form]);

  const calculate = async () => {
    setCalculating(true);
    try {
      const v = await form.validateFields();
      const res: any = await request.post('/fee/calculate', {
        customerId: v.customerId,
        carrier: v.carrier,
        origin: v.origin,
        destination: v.destination,
        actualWeightKg: v.actualWeightKg,
        length: v.length,
        width: v.width,
        height: v.height,
        pieces: v.pieces,
      });
      setResult(res?.data ?? null);
    } catch {
      setResult(null);
    } finally {
      setCalculating(false);
    }
  };

  const reset = () => {
    form.resetFields();
    setResult(null);
  };

  const fromCard = result?.source === 'RATE_CARD';
  const rc = result?.rateCard;

  const rows: FeeRow[] = result
    ? [
        {
          item: tr('Base Freight', '基础运费'),
          basis: `${result.chargeableWeight} kg`,
          unitPrice: rc?.unitPrice ?? null,
          amount: result.estimatedFee,
          note: fromCard
            ? tr(
                `Zone ${rc?.zone} · ${result.chargeableBasis === 'VOLUMETRIC' ? 'Volumetric' : 'Actual'} (DIM /${result.dimDivisor ?? 5000}${result.dimExempted ? ' · Exempt' : ''})`,
                `${rc?.zone} 区 · ${result.chargeableBasis === 'VOLUMETRIC' ? '按体积重' : '按实重'}（DIM /${result.dimDivisor ?? 5000}${result.dimExempted ? ' · 免泡按实重' : ''}）`,
              )
            : tr('Fallback placeholder rate — do not quote externally', '占位费率，不可对外报价'),
        },
        ...(Number(result.fuelSurchargeAmount ?? 0) > 0
          ? [
              {
                item: tr('Fuel Surcharge', '燃油附加费'),
                basis: `${result.fuelSurchargePct}%`,
                unitPrice: null,
                amount: Number(result.fuelSurchargeAmount),
                note: tr('Live carrier FuelSurchargeRate', '按生效中的承运商燃油费率表自动计算'),
              },
            ]
          : []),
      ]
    : [];

  const columns: V4Column<FeeRow>[] = [
    { key: 'item', title: tr('Fee Item', '费用项'), dataIndex: 'item', width: 150 },
    { key: 'basis', title: tr('Billing Basis', '计费基数'), dataIndex: 'basis', width: 130, mono: true },
    {
      key: 'unitPrice',
      title: tr('Unit Price', '单价'),
      width: 110,
      align: 'right',
      mono: true,
      render: (r) => (r.unitPrice === null ? '—' : r.unitPrice),
    },
    {
      key: 'amount',
      title: tr('Amount', '金额'),
      width: 140,
      align: 'right',
      render: (r) =>
        r.amount === null ? (
          <V4StatusPill label={tr('Quote on Request', '面议')} tone="amber" />
        ) : (
          <span className="v4-mono font-bold text-v4-heading">
            {result?.currency} {r.amount.toFixed(2)}
          </span>
        ),
    },
    {
      key: 'note',
      title: tr('Notes', '说明'),
      render: (r) => (r.note ? <span className="text-[12px] text-v4-muted">{r.note}</span> : '—'),
    },
  ];

  const dimLabels = [tr('Length (cm)', '长 (cm)'), tr('Width (cm)', '宽 (cm)'), tr('Height (cm)', '高 (cm)')];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Freight Calculator', '运费试算')}
        subtitle={tr(
          'Calculate shipping rates from active rate cards: postcode → zone → weight tier',
          '按已启用的运费价卡计算：邮编 → 分区 → 重量档',
        )}
        extra={
          <button
            type="button"
            onClick={() => navigate('/logistics/zone-simulator')}
            className="v4-btn-ghost"
          >
            <RocketOutlined />
            <span>{tr('Multi-Node Zone Simulator', '多仓分仓省费试算')}</span>
          </button>
        }
      />

      <Alert
        type="info"
        showIcon
        message={tr(
          'Estimate covers base freight only (excludes fuel surcharge & sales tax)',
          '试算结果为基础运费，不含燃油附加费与消费税',
        )}
        description={tr(
          'Fuel surcharge is billed pass-through per carrier invoice, and sales tax is applied by destination province on (freight + taxable surcharges). Storage & fulfillment fees use separate rate cards in Settings > Rate Cards > Quote Tester.',
          '燃油附加费按承运商实际账单实报实销，消费税按目的省税率在（运费+附加费）基础上计收——两者都不在价卡内，故此处不做估算，以免给出一个对不上账单的数字。仓租与操作费另有价卡，可在「系统设置 › 价卡管理 › 询价试算」查询。',
        )}
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-5">
          <V4Card
            title={tr('Calculation Parameters', '计费参数')}
            subtitle={tr('Select carrier, destination postcode, and parcel weight', '填写承运商、目的地邮编与包裹重量')}
            extra={
              <button type="button" onClick={reset} className="v4-btn-ghost h-8 px-3 text-[12px]">
                <ReloadOutlined />
                <span>{tr('Reset', '重置')}</span>
              </button>
            }
          >
            <Form form={form} name="fee" layout="vertical" initialValues={{ pieces: 1 }}>
              <Form.Item
                label={tr('Customer', '客户')}
                name="customerId"
                extra={tr(
                  'Applies customer contract discount when selected; leave blank for default list rate',
                  '选定客户会套用其合同折扣；留空按默认挂牌价',
                )}
              >
                <Select
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder={tr('(Optional — use default list rate)', '（不指定客户，按挂牌价）')}
                  options={customers.map((c) => ({ value: c.id, label: c.name }))}
                />
              </Form.Item>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Form.Item
                  label={tr('Carrier', '承运商')}
                  name="carrier"
                  rules={[{ required: true, message: tr('Please select a carrier', '请选择承运商') }]}
                >
                  <Select
                    placeholder={tr('Select carrier', '选择承运商')}
                    suffixIcon={<TruckOutlined />}
                    options={carriers.map((c) => ({ value: c.carrier, label: c.carrier }))}
                    notFoundContent={
                      <Empty
                        description={tr('No active shipping rate cards', '没有已启用的运费价卡')}
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                      />
                    }
                  />
                </Form.Item>
                <Form.Item
                  label={tr('Origin Warehouse', '发货仓')}
                  name="origin"
                  extra={
                    origins.length
                      ? undefined
                      : tr('Card does not differentiate origin', '该价卡不区分发货仓')
                  }
                >
                  <Select
                    allowClear
                    placeholder={origins.length ? tr('Select origin', '选择发货仓') : '—'}
                    disabled={!origins.length}
                    options={origins.map((o) => ({ value: o, label: o }))}
                  />
                </Form.Item>
              </div>

              <Form.Item
                label={tr('Destination Postcode', '目的地邮编')}
                name="destination"
                rules={[{ required: true, message: tr('Please enter destination postcode', '请填写目的地邮编') }]}
                extra={tr(
                  'Longest-prefix zone match: V6B takes precedence over V6, and V6 over V',
                  '按最长前缀匹配分区：V6B 优先于 V6，V6 优先于 V',
                )}
              >
                <Input placeholder={tr('e.g. V6B 1A1', '例如 V6B 1A1')} />
              </Form.Item>

              <div className="grid grid-cols-2 gap-3">
                <Form.Item
                  label={tr('Actual Weight / Piece (kg)', '单件实重 (kg)')}
                  name="actualWeightKg"
                  rules={[{ required: true, message: tr('Please enter actual weight', '请填写实重') }]}
                >
                  <InputNumber min={0} step={0.1} style={{ width: '100%' }} placeholder="0.00" />
                </Form.Item>
                <Form.Item label={tr('Pieces', '件数')} name="pieces">
                  <InputNumber min={1} style={{ width: '100%' }} />
                </Form.Item>
              </div>

              <Divider orientation="left" plain>
                <span className="text-[12px] text-v4-muted">
                  {tr('Dimensions (optional — provide all 3)', '体积尺寸（可选，三边需齐全）')}
                </span>
              </Divider>
              <div className="grid grid-cols-3 gap-2.5">
                {(['length', 'width', 'height'] as const).map((k, i) => (
                  <Form.Item key={k} label={dimLabels[i]} name={k}>
                    <InputNumber min={0} style={{ width: '100%' }} placeholder={['L', 'W', 'H'][i]} />
                  </Form.Item>
                ))}
              </div>

              <Button
                type="primary"
                size="large"
                block
                icon={<CalculatorOutlined />}
                loading={calculating}
                onClick={calculate}
              >
                {tr('Calculate Freight', '试算')}
              </Button>
            </Form>
          </V4Card>
        </div>

        <div className="lg:col-span-7 space-y-5">
          {!result ? (
            <V4Card>
              <div className="py-12">
                <Empty
                  description={tr(
                    'Fill in parameters on the left and click Calculate',
                    '填写左侧参数后点击「试算」',
                  )}
                />
              </div>
            </V4Card>
          ) : (
            <>
              {!fromCard && (
                <Alert
                  type="warning"
                  showIcon
                  message={tr('No rate card matched — placeholder estimate shown', '未命中价卡，以下为占位估算')}
                  description={
                    result.fallbackReason ||
                    tr(
                      'Check that carrier, origin, and postcode exist in the rate card zone table.',
                      '请检查承运商、发货仓与邮编是否在价卡的分区表内。',
                    )
                  }
                />
              )}
              {result.quoteOnRequest && (
                <Alert
                  type="warning"
                  showIcon
                  message={tr('Quote on Request Weight Band', '该重量段为面议价')}
                  description={tr(
                    'Exceeds the rate card top weight band; manual quote required (never billed as 0).',
                    '超出价卡最高重量档，需人工报价——系统不会按 0 计费。',
                  )}
                />
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <V4KpiCard
                  icon={<IconFinance size={22} />}
                  tone="primary"
                  label={tr('Estimated Freight', '预估运费')}
                  value={
                    result.estimatedFee === null || result.estimatedFee === undefined
                      ? '—'
                      : `${result.currency ?? ''} ${Number(result.estimatedFee).toFixed(2)}`.trim()
                  }
                />
                <V4KpiCard
                  icon={<IconTransit size={22} />}
                  tone="chart2"
                  label={tr('Chargeable Weight', '计费重量')}
                  value={`${result.chargeableWeight} kg`}
                />
                <V4KpiCard
                  icon={<IconWarehouse size={22} />}
                  tone="neutral"
                  label={tr('List Price', '标准价')}
                  value={
                    rc && rc.discountRatio !== 1 && rc.listUnitPrice !== null
                      ? rc.listUnitPrice
                      : '—'
                  }
                />
              </div>

              <V4Card title={tr('Fee Breakdown', '计费明细')}>
                <V4DataTable<FeeRow>
                  rowKey={(r, i) => `${r.item}-${i}`}
                  columns={columns}
                  dataSource={rows}
                  pagination={false}
                />
              </V4Card>

              <V4Card title={tr('Rating Basis', '计费依据')}>
                <Descriptions size="small" column={2} bordered>
                  <Descriptions.Item label={tr('Total Actual Weight', '实重合计')}>
                    <span className="v4-mono">{result.totalWeight} kg</span>
                  </Descriptions.Item>
                  <Descriptions.Item label={tr('Volumetric Weight', '体积重')}>
                    <span className="v4-mono">{result.volumetricWeight} kg</span>
                  </Descriptions.Item>
                  <Descriptions.Item label={tr('Chargeable Basis', '计费依据')} span={2}>
                    <div className="flex flex-wrap items-center gap-2">
                      {result.chargeableBasis === 'VOLUMETRIC' ? (
                        <V4StatusPill
                          label={tr('Volumetric (Vol > Actual)', '按体积重（体积重 > 实重）')}
                          tone="amber"
                        />
                      ) : (
                        <V4StatusPill label={tr('Actual Weight', '按实重')} tone="green" />
                      )}
                      <span className="text-[12px] text-v4-muted">
                        {tr('Volumetric = L × W × H ÷ 5000', '体积重 = 长×宽×高 ÷ 5000')}
                      </span>
                    </div>
                  </Descriptions.Item>
                  {fromCard && (
                    <>
                      <Descriptions.Item label={tr('Matched Rate Card', '命中价卡')} span={2}>
                        <span className="font-semibold text-v4-heading">{rc.name}</span>
                      </Descriptions.Item>
                      <Descriptions.Item label={tr('Price Source', '价格来源')}>
                        {rc.resolvedFrom === 'CUSTOMER' ? (
                          <V4StatusPill label={tr('Customer Assigned', '客户专属')} tone="primary" />
                        ) : (
                          <V4StatusPill label={tr('Default List Rate', '默认挂牌价')} tone="neutral" />
                        )}
                      </Descriptions.Item>
                      <Descriptions.Item label={tr('Discount Ratio', '折扣系数')}>
                        {rc.discountRatio === 1
                          ? tr('Standard (1.0)', '标准价')
                          : tr(
                              `${rc.discountRatio} (${Math.round((1 - rc.discountRatio) * 100)}% off)`,
                              `${rc.discountRatio}（${Math.round((1 - rc.discountRatio) * 100)}% 折让）`,
                            )}
                      </Descriptions.Item>
                      <Descriptions.Item label={tr('Zone', '计费分区')}>
                        <span className="v4-mono font-semibold">{rc.zone}</span>
                      </Descriptions.Item>
                      <Descriptions.Item label={tr('Weight Band', '命中重量档')}>
                        <span className="v4-mono">
                          {rc.band?.from ?? 0} – {rc.band?.to ?? '∞'}
                        </span>
                      </Descriptions.Item>
                      {rc.minFeeApplied && (
                        <Descriptions.Item label={tr('Notice', '提示')} span={2}>
                          <div className="flex flex-wrap items-center gap-2">
                            <V4StatusPill label={tr('Minimum Fee Applied', '已按最低收费计')} tone="amber" />
                            <span className="text-[12px] text-v4-muted">
                              {tr('Minimum fee is not discounted', '最低收费不参与折扣')}
                            </span>
                          </div>
                        </Descriptions.Item>
                      )}
                    </>
                  )}
                  <Descriptions.Item label={tr('Details', '说明')} span={2}>
                    {result.details}
                  </Descriptions.Item>
                </Descriptions>
              </V4Card>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default FeeCalculator;
