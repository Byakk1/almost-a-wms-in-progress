import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Descriptions,
  Divider,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Spin,
  Table,
  Tag,
} from 'antd';
import { MergeCellsOutlined, SplitCellsOutlined } from '@ant-design/icons';
import request, { isStaleError } from '../../utils/request';
import { canDoAction, useRole } from '../../router/permissions';
import PickPanel from './components/PickPanel';
import PackPanel from './components/PackPanel';
import ShipModal, { type ShipTarget } from './components/ShipModal';
import ResolveExceptionModal, { type ResolveTarget } from './components/ResolveExceptionModal';
import Phase1OrderTools from './components/Phase1OrderTools';
import {
  SmartMergeModal,
  SplitOrderModal,
  type SplitOrderItemInput,
} from './components/SplitMergeModals';
import { UI_STALE_NOTE, type OrderDetail } from './components/types';
import Authorized from '../../components/Authorized';
import ReasonModal, { type ReasonValues } from '../../components/ReasonModal';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import { useSystemModules } from '../../contexts/SystemModulesContext';
import {
  V4PageHeader,
  V4Card,
  V4FilterBar,
  V4DataTable,
  V4ExportButton,
  V4StatusPill,
  V4Segmented,
  V4KpiCard,
  IconOutbound,
  IconPlus,
  IconPda,
  IconTransit,
  IconAlert,
  type V4Column,
  type V4Tone,
  type V4RowActionItem,
} from '../../components/v4';

type OutboundStatus =
  | 'PENDING'
  | 'ON_HOLD_FUNDS'
  | 'ON_HOLD_PRICING'
  | 'ALLOCATED'
  | 'WAVE_ASSIGNED'
  | 'PICKING'
  | 'PICKED'
  | 'PACKING'
  | 'PACKED'
  | 'SHIPPED'
  | 'SIGNED'
  | 'EXCEPTION'
  | 'CANCELLED';

interface OutboundOrderRow {
  id: string;
  orderNo: string;
  customerName: string;
  totalItems: number;
  status: OutboundStatus;
  createdAt: string;
  recipientName?: string | null;
  carrier?: string | null;
  trackingNo?: string | null;
  fee?: string | null;
  estimatedFreezeAmount?: string | number | null;
  freezeCurrency?: string | null;
  platformChannel?: string | null;
  shipByDeadlineAt?: string | null;
}

interface RowAction {
  key: string;
  en: string;
  zh: string;
  endpoint?: string;
  modal?: 'pick' | 'pack' | 'ship' | 'resolve' | 'exception' | 'override-pricing';
  perm?: string;
  danger?: boolean;
}

const CANCEL: RowAction = {
  key: 'cancel',
  en: 'Cancel',
  zh: '取消',
  endpoint: 'cancel',
  perm: 'outbound.cancel',
  danger: true,
};

const EXCEPTION: RowAction = {
  key: 'exception',
  en: 'Flag Issue',
  zh: '标记异常',
  modal: 'exception',
  danger: true,
};

const EXCEPTION_TYPES = ['缺货', '破损', '地址错误', '其他'];
const POST_SHIP_EXCEPTION_TYPES = ['丢件', '破损', '物流退回', '地址错误', '其他'];

const ACTIONS: Partial<Record<OutboundStatus, RowAction[]>> = {
  PENDING: [
    { key: 'allocate', en: 'Allocate', zh: '分配库存', endpoint: 'allocate', perm: 'outbound.allocate' },
    CANCEL,
    EXCEPTION,
  ],
  ON_HOLD_FUNDS: [
    { key: 'release-hold', en: 'Verify & Release Hold', zh: '核验余额并释放', endpoint: 'release-hold', perm: 'outbound.allocate' },
    CANCEL,
  ],
  ON_HOLD_PRICING: [
    { key: 'release-hold', en: 'Re-Price & Allocate', zh: '重新核价并分配', endpoint: 'release-hold', perm: 'outbound.allocate' },
    { key: 'override-pricing', en: 'Manual Override', zh: '财务核价特批', modal: 'override-pricing', perm: 'outbound.overridePricing' },
    CANCEL,
  ],
  ALLOCATED: [
    { key: 'start-picking', en: 'Start Picking', zh: '开始拣货', endpoint: 'start-picking', modal: 'pick', perm: 'outbound.pick' },
    CANCEL,
    EXCEPTION,
  ],
  WAVE_ASSIGNED: [
    { key: 'start-picking', en: 'Start Picking', zh: '开始拣货', endpoint: 'start-picking', modal: 'pick', perm: 'outbound.pick' },
    CANCEL,
    EXCEPTION,
  ],
  PICKING: [
    { key: 'pick', en: 'Pick', zh: '拣货', modal: 'pick', perm: 'outbound.pick' },
    EXCEPTION,
  ],
  PICKED: [
    { key: 'start-packing', en: 'Start Packing', zh: '开始打包', endpoint: 'start-packing', modal: 'pack', perm: 'outbound.pack' },
    EXCEPTION,
  ],
  PACKING: [
    { key: 'pack', en: 'Pack', zh: '打包', modal: 'pack', perm: 'outbound.pack' },
    EXCEPTION,
  ],
  PACKED: [
    { key: 'ship', en: 'Ship', zh: '签出发货', modal: 'ship', perm: 'outbound.ship' },
    EXCEPTION,
  ],
  SHIPPED: [
    { key: 'sign', en: 'Confirm Sign', zh: '物流确认', endpoint: 'sign', perm: 'outbound.sign' },
    EXCEPTION,
  ],
  EXCEPTION: [
    { key: 'resolve', en: 'Resolve', zh: '处理', modal: 'resolve', perm: 'outbound.exceptionResolve' },
    CANCEL,
  ],
};

const STATUS_META: Record<OutboundStatus, { en: string; zh: string; tone: V4Tone }> = {
  PENDING: { en: 'Pending', zh: '待分配', tone: 'neutral' },
  ON_HOLD_FUNDS: { en: 'Funds Hold', zh: '欠费挂起', tone: 'red' },
  ON_HOLD_PRICING: { en: 'Pricing Hold', zh: '待核价挂起', tone: 'red' },
  ALLOCATED: { en: 'Allocated', zh: '已分配', tone: 'chart2' },
  WAVE_ASSIGNED: { en: 'Wave Assigned', zh: '已加波次', tone: 'chart2' },
  PICKING: { en: 'Picking', zh: '拣货中', tone: 'primary' },
  PICKED: { en: 'Picked', zh: '拣货完成', tone: 'primary' },
  PACKING: { en: 'Packing', zh: '打包中', tone: 'amber' },
  PACKED: { en: 'Packed', zh: '已打包', tone: 'green' },
  SHIPPED: { en: 'Shipped', zh: '已发货', tone: 'green' },
  SIGNED: { en: 'Signed', zh: '已签收', tone: 'green' },
  EXCEPTION: { en: 'Exception', zh: '异常', tone: 'red' },
  CANCELLED: { en: 'Cancelled', zh: '已取消', tone: 'neutral' },
};

const DETAIL_GROUPS: Array<{
  titleEn: string;
  titleZh: string;
  fields: Array<{ key: string; en: string; zh: string }>;
}> = [
  {
    titleEn: 'Recipient Info',
    titleZh: '收件信息',
    fields: [
      { key: 'recipientName', en: 'Recipient', zh: '收件人' },
      { key: 'recipientCompany', en: 'Company', zh: '公司' },
      { key: 'recipientPhone', en: 'Phone', zh: '电话' },
      { key: 'recipientEmail', en: 'Email', zh: '邮箱' },
      { key: 'recipientCountry', en: 'Country', zh: '国家' },
      { key: 'recipientProvince', en: 'State/Province', zh: '省/州' },
      { key: 'recipientCity', en: 'City', zh: '城市' },
      { key: 'recipientDistrict', en: 'District', zh: '区' },
      { key: 'recipientZip', en: 'ZIP/Postal', zh: '邮编' },
      { key: 'recipientAddress1', en: 'Address 1', zh: '地址1' },
      { key: 'recipientAddress2', en: 'Address 2', zh: '地址2' },
      { key: 'recipientAddress3', en: 'Address 3', zh: '地址3' },
      { key: 'shipToCode', en: 'Ship-To Code', zh: '收货地址代码' },
      { key: 'addressType', en: 'Address Type', zh: '地址分类' },
      { key: 'remark', en: 'Remark', zh: '备注' },
    ],
  },
  {
    titleEn: 'Carrier & Tracking',
    titleZh: '承运与跟踪',
    fields: [
      { key: 'carrier', en: 'Carrier', zh: '承运商' },
      { key: 'trackingNo', en: 'Tracking No', zh: '跟踪号' },
      { key: 'trackingNo1', en: 'Tracking No 1', zh: '跟踪号1' },
      { key: 'trackingTrace', en: 'Latest Trace', zh: '最新轨迹' },
      { key: 'trackingTrace1', en: 'Latest Trace 1', zh: '最新轨迹1' },
      { key: 'multiPackage', en: 'Multi-Parcel', zh: '一票多件' },
    ],
  },
  {
    titleEn: 'Shipper & Service',
    titleZh: '发货人与服务',
    fields: [
      { key: 'shipperNameZh', en: 'Shipper (ZH)', zh: '发货人(中)' },
      { key: 'shipperNameEn', en: 'Shipper (EN)', zh: '发货人(英)' },
      { key: 'shipperId', en: 'Shipper ID', zh: '发货人ID' },
      { key: 'serviceName', en: 'Service', zh: '服务名称' },
      { key: 'serviceLocked', en: 'Service Locked', zh: '锁定服务' },
      { key: 'serviceUpdated', en: 'Service Updated', zh: '服务已更新' },
    ],
  },
  {
    titleEn: 'References & Source',
    titleZh: '引用与来源',
    fields: [
      { key: 'customerRef', en: 'Customer Ref', zh: '客户参考号' },
      { key: 'platformRef', en: 'Platform Ref', zh: '平台参考号' },
      { key: 'platformCode', en: 'Platform Code', zh: '平台代码' },
      { key: 'platformChannel', en: 'Platform Channel', zh: '半托管渠道' },
      { key: 'shipByDeadlineAt', en: 'Ship-By SLA', zh: '发货截止 SLA' },
      { key: 'orderSource', en: 'Order Source', zh: '订单来源' },
      { key: 'creator', en: 'Creator', zh: '创建人' },
      { key: 'inboundOrderNo', en: 'Inbound Order', zh: '所属入库单' },
      { key: 'inboundContainerNo', en: 'Inbound Container', zh: '入库柜号' },
    ],
  },
  {
    titleEn: 'Billing',
    titleZh: '费用',
    fields: [
      { key: 'transactionAmount', en: 'Order Amount', zh: '交易金额' },
      { key: 'transactionCurrency', en: 'Currency', zh: '交易币种' },
      { key: 'fee', en: 'Fulfillment Fee', zh: '费用' },
      { key: 'estimatedFreezeAmount', en: 'Wallet Freeze', zh: '预估资金冻结' },
      { key: 'freezeCurrency', en: 'Freeze Currency', zh: '冻结币种' },
      { key: 'freezeReleasedAt', en: 'Freeze Released At', zh: '冻结释放时间' },
    ],
  },
  {
    titleEn: 'Weight / Volume / Parcel',
    titleZh: '重量 / 体积 / 包裹',
    fields: [
      { key: 'totalWeightKg', en: 'Total Weight (kg)', zh: '总重量(KG)' },
      { key: 'totalVolumeCbm', en: 'Total Volume (CBM)', zh: '总体积(CBM)' },
      { key: 'packageLength', en: 'Length', zh: '长' },
      { key: 'packageWidth', en: 'Width', zh: '宽' },
      { key: 'packageHeight', en: 'Height', zh: '高' },
      { key: 'packageActualWeight', en: 'Actual Weight', zh: '实际重量' },
      { key: 'packageBillingWeight', en: 'Billable Weight', zh: '计费重量' },
      { key: 'packageActualVolume', en: 'Actual Volume', zh: '实际体积' },
    ],
  },
  {
    titleEn: 'Lifecycle Timestamps',
    titleZh: '生命周期',
    fields: [
      { key: 'pickingType', en: 'Picking Type', zh: '拣货类型' },
      { key: 'submittedAt', en: 'Submitted At', zh: '提交时间' },
      { key: 'allocatedAt', en: 'Allocated At', zh: '分配时间' },
      { key: 'pickingStartedAt', en: 'Picking Started', zh: '开始拣货' },
      { key: 'pickedAt', en: 'Picked At', zh: '拣货完成' },
      { key: 'packingStartedAt', en: 'Packing Started', zh: '开始打包' },
      { key: 'packedAt', en: 'Packed At', zh: '打包完成' },
      { key: 'shippedAt', en: 'Shipped At', zh: '出库时间' },
      { key: 'signedAt', en: 'Signed At', zh: '物流签收' },
      { key: 'cancelledAt', en: 'Cancelled At', zh: '取消时间' },
      { key: 'exceptionReason', en: 'Exception Reason', zh: '异常原因' },
      { key: 'cancelResult', en: 'Cancel Result', zh: '取消结果' },
    ],
  },
];

const fmtDetail = (key: string, val: unknown, isEn: boolean): string => {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'boolean') return val ? (isEn ? 'Yes' : '是') : (isEn ? 'No' : '否');
  if (/At$/.test(key) && typeof val === 'string') return val.replace('T', ' ').slice(0, 19);
  return String(val);
};

const fmtDate = (v?: string | null) => (v ? v.replace('T', ' ').slice(0, 19) : '—');

const SAFE_SPLIT_MERGE_STATUSES = new Set([
  'PENDING',
  'ON_HOLD_FUNDS',
  'ON_HOLD_PRICING',
  'ALLOCATED',
]);

type OutboundDetail = Record<string, any> & {
  orderNo: string;
  customerName: string;
  status: string;
  warehouseCode: string | null;
  warehouseAddress: string | null;
  totalProductCount: number;
  items: Array<{
    productId?: string;
    sku?: string;
    externalSkuId?: string | null;
    productName?: string;
    nameZh?: string | null;
    nameEn?: string | null;
    requiredQty: number;
    pickedQty: number;
    packedQty: number;
    shippedQty?: number;
    declaredValue?: number | null;
    currency?: string | null;
    hasShippingBag?: boolean;
    productWeight?: number | null;
    weightUnit?: string | null;
  }>;
  exceptions: Array<{ id: string; exceptionNo?: string; type?: string; reason?: string; status?: string }>;
};

const FULFILLMENT_OPTIONAL_FIELDS: Array<{ name: string; en: string; zh: string }> = [
  { name: 'recipientName', en: 'Recipient', zh: '收件人' },
  { name: 'recipientPhone', en: 'Phone', zh: '电话' },
  { name: 'recipientCountry', en: 'Country', zh: '国家' },
  { name: 'recipientProvince', en: 'State / Province', zh: '省/州' },
  { name: 'recipientCity', en: 'City', zh: '城市' },
  { name: 'recipientZip', en: 'ZIP / Postal', zh: '邮编' },
  { name: 'recipientAddress1', en: 'Street Address', zh: '收件地址' },
  { name: 'carrier', en: 'Carrier', zh: '承运商' },
  { name: 'trackingNo', en: 'Tracking No', zh: '跟踪号' },
  { name: 'remark', en: 'Remark', zh: '备注' },
];

const CreateOrderModal: React.FC<{ open: boolean; onClose: () => void; onSuccess: () => void }> = ({
  open,
  onClose,
  onSuccess,
}) => {
  const { tr } = useI18n();
  const { billingEnabled, defaultCustomerId } = useSystemModules();
  const hideCustomerField = !billingEnabled && Boolean(defaultCustomerId);
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);
  const [customers, setCustomers] = useState<Array<{ label: string; value: string }>>([]);
  const [warehouses, setWarehouses] = useState<Array<{ label: string; value: string }>>([]);
  const [products, setProducts] = useState<Array<{ label: string; value: string }>>([]);

  useEffect(() => {
    if (!open) return;
    (async () => {
      try {
        const [c, w, p]: any[] = await Promise.all([
          hideCustomerField
            ? Promise.resolve({ data: [] })
            : request.get('/customers', { params: { pageSize: 200 } }),
          request.get('/warehouses'),
          request.get('/products', {
            params: {
              pageSize: 500,
              ...(hideCustomerField && defaultCustomerId ? { customerId: defaultCustomerId } : {}),
            },
          }),
        ]);
        if (!hideCustomerField) {
          setCustomers(
            (c?.data ?? []).map((x: any) => ({
              value: x.id,
              label: `${x.name}${x.customerCode ? ` (${x.customerCode})` : ''}`,
            })),
          );
        }
        setWarehouses(
          (w?.data ?? []).map((x: any) => ({
            value: x.id,
            label: `${x.code}${x.name ? ` · ${x.name}` : ''}`,
          })),
        );
        setProducts(
          (p?.data ?? []).map((x: any) => ({
            value: x.id,
            label: `${x.sku}${x.name ? ` · ${x.name}` : ''}`,
          })),
        );
        if (hideCustomerField && defaultCustomerId) {
          form.setFieldsValue({ customerId: defaultCustomerId });
        }
      } catch {
        // request interceptor surfaces the error
      }
    })();
  }, [open, hideCustomerField, defaultCustomerId, form]);

  const handleOk = async () => {
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      await request.post('/outbound-orders', {
        ...values,
        ...(hideCustomerField && defaultCustomerId ? { customerId: defaultCustomerId } : {}),
      });
      message.success(tr('Outbound order created', '出库单已创建'));
      form.resetFields();
      onSuccess();
      onClose();
    } catch {
      // request interceptor surfaces the error
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={tr('New Outbound Order', '新建出库单')}
      open={open}
      onOk={handleOk}
      confirmLoading={submitting}
      onCancel={onClose}
      okText={tr('Create Order', '创建')}
      cancelText={tr('Cancel', '取消')}
      width={720}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" initialValues={{ items: [{}] }}>
        <Form.Item
          name="customerId"
          label={tr('Customer', '客户')}
          hidden={hideCustomerField}
          rules={hideCustomerField ? [] : [{ required: true, message: tr('Please select a customer', '请选择客户') }]}
        >
          <Select showSearch optionFilterProp="label" options={customers} placeholder={tr('Select customer', '选择客户')} />
        </Form.Item>
        <Form.Item
          name="warehouseId"
          label={tr('Warehouse', '海外仓')}
          rules={[{ required: true, message: tr('Please select a warehouse', '请选择仓库') }]}
        >
          <Select showSearch optionFilterProp="label" options={warehouses} placeholder={tr('Select warehouse', '选择仓库')} />
        </Form.Item>

        <div className="text-[13px] font-semibold text-v4-heading mb-2">{tr('Line Items', '商品明细')}</div>
        <Form.List name="items">
          {(fields, { add, remove }) => (
            <div className="flex flex-col gap-2 mb-2">
              {fields.map(({ key, name }) => (
                <Space key={key} align="baseline">
                  <Form.Item
                    name={[name, 'productId']}
                    rules={[{ required: true, message: tr('Select product', '选择商品') }]}
                    className="mb-0"
                  >
                    <Select
                      showSearch
                      optionFilterProp="label"
                      options={products}
                      placeholder={tr('Product SKU', '商品 SKU')}
                      style={{ width: 280 }}
                    />
                  </Form.Item>
                  <Form.Item
                    name={[name, 'requiredQty']}
                    rules={[{ required: true, message: tr('Qty', '数量') }]}
                    className="mb-0"
                  >
                    <InputNumber min={1} placeholder={tr('Qty', '数量')} style={{ width: 82 }} />
                  </Form.Item>
                  <Form.Item name={[name, 'declaredValue']} className="mb-0">
                    <InputNumber min={0} step={0.01} precision={2} placeholder={tr('Decl. Val', '申报价')} style={{ width: 98 }} />
                  </Form.Item>
                  <Form.Item name={[name, 'currency']} className="mb-0">
                    <Input maxLength={8} placeholder="USD" style={{ width: 64 }} />
                  </Form.Item>
                  {fields.length > 1 && (
                    <button
                      type="button"
                      className="border-0 bg-transparent p-0 text-[12.5px] font-semibold text-v4-red hover:underline cursor-pointer"
                      onClick={() => remove(name)}
                    >
                      {tr('Remove', '删除')}
                    </button>
                  )}
                </Space>
              ))}
              <button
                type="button"
                onClick={() => add()}
                className="self-start border-0 bg-transparent p-0 text-[12.5px] font-semibold text-v4-primary hover:underline cursor-pointer"
              >
                + {tr('Add Line Item', '添加明细行')}
              </button>
            </div>
          )}
        </Form.List>

        <Divider orientation="left" plain>
          {tr('Fulfillment Details (Optional)', '履约信息（选填）')}
        </Divider>
        <div className="grid grid-cols-2 gap-x-4">
          {FULFILLMENT_OPTIONAL_FIELDS.map((f) => (
            <Form.Item key={f.name} name={f.name} label={tr(f.en, f.zh)}>
              <Input />
            </Form.Item>
          ))}
        </div>
      </Form>
    </Modal>
  );
};

const BulkImportModal: React.FC<{ open: boolean; onClose: () => void; onSuccess: () => void }> = ({
  open,
  onClose,
  onSuccess,
}) => {
  const { tr } = useI18n();
  const [text, setText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{
    created: number;
    total: number;
    orderNos: string[];
    errors: string[];
  } | null>(null);

  const close = () => {
    setText('');
    setResult(null);
    onClose();
  };

  const handleOk = async () => {
    let payload: { orders: unknown[] };
    try {
      const parsed = JSON.parse(text);
      payload = Array.isArray(parsed) ? { orders: parsed } : parsed;
    } catch {
      message.error(tr('Invalid JSON format', 'JSON 解析失败，请检查格式'));
      return;
    }
    if (!payload?.orders || !Array.isArray(payload.orders) || payload.orders.length === 0) {
      message.error(tr('Provide an orders array with at least 1 order', '需提供 orders 数组（至少 1 单）'));
      return;
    }
    setSubmitting(true);
    try {
      const res: any = await request.post('/outbound-orders/bulk-import', payload);
      setResult(res?.data ?? null);
      if ((res?.data?.created ?? 0) > 0) onSuccess();
    } catch {
      // request interceptor surfaces the error
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={tr('Bulk Import Outbound Orders (JSON)', '批量导入出库单 (JSON)')}
      open={open}
      onOk={handleOk}
      confirmLoading={submitting}
      onCancel={close}
      width={680}
      okText={tr('Import', '导入')}
      cancelText={tr('Cancel', '取消')}
      destroyOnHidden
    >
      <div className="text-[12.5px] mb-2 text-v4-muted">
        {tr(
          'Paste JSON array [{...}] or {"orders":[...]}. Each order needs customerId, warehouseId, and items[] (productId + requiredQty).',
          '粘贴出库单 JSON：数组 [{...}] 或 {"orders":[...]}。每单需含 customerId / warehouseId / items[]（productId + requiredQty）。',
        )}
      </div>
      <Input.TextArea
        rows={10}
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="v4-mono"
        placeholder={'[{"customerId":"...","warehouseId":"...","items":[{"productId":"...","requiredQty":1}]}]'}
      />
      {result && (
        <div className="mt-3 rounded-[12px] bg-v4-elevated border border-v4-border p-3">
          <div className="v4-mono text-[12px] text-v4-ink">
            {tr(
              `Imported ${result.created}/${result.total}; Orders: ${result.orderNos?.join(', ') || '—'}`,
              `成功 ${result.created} / ${result.total}；单号：${result.orderNos?.join(', ') || '-'}`,
            )}
          </div>
          {result.errors?.length > 0 && (
            <ul className="mt-1.5 mb-0 pl-4 text-[12px] text-v4-red">
              {result.errors.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
};

const BOARD_STAGES: Array<{
  key: 'pending' | 'picking' | 'shipped';
  titleEn: string;
  titleZh: string;
  subtitleEn: string;
  subtitleZh: string;
  tone: V4Tone;
  statuses: OutboundStatus[];
}> = [
  {
    key: 'pending',
    titleEn: 'Pending / Allocated',
    titleZh: '待分配 / 已分配',
    subtitleEn: 'Awaiting allocation, funds/pricing hold, or wave release',
    subtitleZh: '待分配库存、欠费/待核价挂起或编入波次',
    tone: 'amber',
    statuses: ['PENDING', 'ON_HOLD_FUNDS', 'ON_HOLD_PRICING', 'ALLOCATED', 'WAVE_ASSIGNED'],
  },
  {
    key: 'picking',
    titleEn: 'Picking / Packing',
    titleZh: '拣货与打包中',
    subtitleEn: 'Active floor fulfillment execution',
    subtitleZh: '仓内扫码拣货与称重打包',
    tone: 'primary',
    statuses: ['PICKING', 'PICKED', 'PACKING'],
  },
  {
    key: 'shipped',
    titleEn: 'Packed / Shipped',
    titleZh: '已打包 / 已发货',
    subtitleEn: 'Ready for carrier handover or signed',
    subtitleZh: '待承运商交接或已完成签收',
    tone: 'green',
    statuses: ['PACKED', 'SHIPPED', 'SIGNED'],
  },
];

const OutboundList: React.FC = () => {
  const { tr, isEn } = useI18n();
  const role = useRole();

  const [viewMode, setViewMode] = useState<'list' | 'board'>('list');
  const [rows, setRows] = useState<OutboundOrderRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);

  const [orderNo, setOrderNo] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [slaUrgentHours, setSlaUrgentHours] = useState('');
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);

  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailData, setDetailData] = useState<OutboundDetail | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [splitTarget, setSplitTarget] = useState<{
    id: string;
    orderNo: string;
    items: SplitOrderItemInput[];
  } | null>(null);
  const canSplitMerge =
    role === 'SUPER_ADMIN' || role === 'WAREHOUSE_ADMIN' || role === 'CUSTOMER_SERVICE';

  const [pickFor, setPickFor] = useState<string | null>(null);
  const [packFor, setPackFor] = useState<string | null>(null);
  const [shipFor, setShipFor] = useState<ShipTarget | null>(null);
  const [resolving, setResolving] = useState<ResolveTarget | null>(null);
  const [exceptionFor, setExceptionFor] = useState<OutboundOrderRow | null>(null);
  const [overridePricingFor, setOverridePricingFor] = useState<OutboundOrderRow | null>(null);
  const [overrideForm] = Form.useForm();
  const [overrideSubmitting, setOverrideSubmitting] = useState(false);

  const fetchOutbound = useCallback(
    async (
      nextPage = page,
      nextPageSize = pageSize,
      filters?: { orderNo?: string; customerName?: string; status?: string; slaUrgentHours?: string },
      mode = viewMode,
    ) => {
      const f = filters ?? { orderNo, customerName, status: statusFilter, slaUrgentHours };
      setLoading(true);
      try {
        const res: any = await request.get('/outbound-orders', {
          params: {
            page: mode === 'board' ? 1 : nextPage,
            pageSize: mode === 'board' ? 60 : nextPageSize,
            orderNo: f.orderNo?.trim() || undefined,
            customerName: f.customerName?.trim() || undefined,
            status: f.status || undefined,
            slaUrgentHours: f.slaUrgentHours ? Number(f.slaUrgentHours) : undefined,
          },
        });
        const list: OutboundOrderRow[] = res?.data ?? [];
        setRows(list);
        setTotal(res?.pagination?.total ?? list.length);
      } catch {
        // request.ts interceptor surfaces errors
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, orderNo, customerName, statusFilter, slaUrgentHours, viewMode],
  );

  useEffect(() => {
    fetchOutbound(page, pageSize, undefined, viewMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, statusFilter, slaUrgentHours, viewMode]);

  const reload = () => fetchOutbound(page, pageSize, undefined, viewMode);
  const closePanels = () => {
    setPickFor(null);
    setPackFor(null);
    reload();
  };
  const onPanelStale = () => {
    message.info(UI_STALE_NOTE);
    closePanels();
  };

  const handleSearch = () => {
    setPage(1);
    fetchOutbound(1, pageSize, undefined, viewMode);
  };

  const handleReset = () => {
    setOrderNo('');
    setCustomerName('');
    setStatusFilter('');
    setSlaUrgentHours('');
    setPage(1);
    fetchOutbound(1, pageSize, { orderNo: '', customerName: '', status: '', slaUrgentHours: '' }, viewMode);
  };

  const [detailLabels, setDetailLabels] = useState<any[]>([]);
  const [carrierAccounts, setCarrierAccounts] = useState<any[]>([]);
  const [rateShopOpen, setRateShopOpen] = useState(false);
  const [rateShopLoading, setRateShopLoading] = useState(false);
  const [rateShopResult, setRateShopResult] = useState<any | null>(null);
  const [selectedCarrierAccountId, setSelectedCarrierAccountId] = useState<string | undefined>(undefined);
  const [buyingRateId, setBuyingRateId] = useState<string | null>(null);
  const [voidingLabelId, setVoidingLabelId] = useState<string | null>(null);

  const openDetail = async (id: string) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailData(null);
    setDetailLabels([]);
    try {
      const [res, lblRes, accRes]: any[] = await Promise.all([
        request.get(`/outbound-orders/${id}`),
        request.get(`/outbound-orders/${id}/labels`).catch(() => ({ data: [] })),
        request.get('/carriers/accounts').catch(() => ({ data: [] })),
      ]);
      setDetailData(res?.data ?? null);
      setDetailLabels(Array.isArray(lblRes?.data) ? lblRes.data : []);
      setCarrierAccounts(Array.isArray(accRes?.data) ? accRes.data : []);
    } catch {
      setDetailData(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleRateShop = async (orderId: string, accountId?: string, autoBuy = false) => {
    setRateShopOpen(true);
    setRateShopLoading(true);
    setRateShopResult(null);
    try {
      if (!accountId) {
        const res: any = await request.post(`/carriers/orders/${orderId}/auto-rate-shop`, {
          includeLocalCostCards: true,
          autoBuy,
          forceRegenerate: Boolean(detailData?.trackingNo),
        });
        const data = res?.data ?? null;
        setRateShopResult(data ? { ...data, isAutoShop: true } : null);
        if (autoBuy && data?.purchasedLabel?.trackingNo) {
          message.success(
            tr(
              `Auto-purchased cheapest label: ${data.purchasedLabel.trackingNo} (${data.purchasedLabel.carrier})`,
              `已自动购买最优渠道面单：${data.purchasedLabel.trackingNo}（${data.purchasedLabel.carrier}）`,
            ),
          );
          setRateShopOpen(false);
          await openDetail(orderId);
          reload();
        }
      } else {
        const res: any = await request.post(`/carriers/orders/${orderId}/rate-shop`, {
          carrierAccountId: accountId,
        });
        setRateShopResult(res?.data ?? null);
      }
    } catch {
      // handled by interceptor
    } finally {
      setRateShopLoading(false);
    }
  };

  const handleBuyRate = async (orderId: string, quote: any) => {
    setBuyingRateId(quote.rateId);
    try {
      const res: any = await request.post(`/carriers/orders/${orderId}/buy-label`, {
        carrierAccountId:
          quote.carrierAccountId || rateShopResult?.carrierAccountId || selectedCarrierAccountId || undefined,
        carrier: quote.carrier,
        serviceLevel: quote.serviceLevel,
        rateId: quote.rateId,
        shipmentId: quote.shipmentId,
        forceRegenerate: Boolean(detailData?.trackingNo),
      });
      message.success(
        tr(
          `Label purchased: ${res?.data?.trackingNo ?? ''} (${quote.carrier})`,
          `面单购买成功：${res?.data?.trackingNo ?? ''}（${quote.carrier}）`,
        ),
      );
      setRateShopOpen(false);
      await openDetail(orderId);
      reload();
    } catch {
      // handled by interceptor
    } finally {
      setBuyingRateId(null);
    }
  };

  const handleVoidLabel = async (labelId: string, orderId: string) => {
    setVoidingLabelId(labelId);
    try {
      const res: any = await request.post(`/carriers/labels/${labelId}/void`, {
        reason: 'Manual void from outbound detail',
      });
      message.success(
        tr(
          `Label voided (${res?.data?.status ?? 'VOIDED'})`,
          `面单作废成功（状态：${res?.data?.status ?? 'VOIDED'}）`,
        ),
      );
      await openDetail(orderId);
    } catch {
      await openDetail(orderId);
    } finally {
      setVoidingLabelId(null);
    }
  };

  const runAction = async (id: string, endpoint: string) => {
    try {
      const res: any = await request.post(`/outbound-orders/${id}/${endpoint}`);
      if (res?.data?.heldForPricing) {
        message.warning(
          tr(
            `Pricing check failed (${res.data.pricingStatus ?? 'ERROR'}) — order moved to Pricing Hold: ${res.data.reason ?? ''}`,
            `预付费核价失败（${res.data.pricingStatus ?? 'ERROR'}），订单已挂起为「待核价挂起」：${res.data.reason ?? ''}`,
          ),
        );
      } else if (res?.data?.heldForFunds) {
        message.warning(
          tr(
            `Insufficient funds (${res.data.availableFunds} < ${res.data.requiredAmount} ${res.data.currency ?? ''}) — order moved to Funds Hold`,
            `可用资金不足（可用 ${res.data.availableFunds} < 预估 ${res.data.requiredAmount} ${res.data.currency ?? ''}），订单已自动挂起为「欠费挂起」`,
          ),
        );
      } else {
        message.success(tr('Action completed', '操作成功'));
      }
      reload();
    } catch (err) {
      if (isStaleError(err)) reload();
    }
  };

  const submitException = async ({ type, text }: ReasonValues) => {
    if (!exceptionFor) return true;
    try {
      await request.post(`/outbound-orders/${exceptionFor.id}/exception`, { type, reason: text });
      message.success(tr(`${exceptionFor.orderNo} flagged as exception`, `${exceptionFor.orderNo} 已标记异常`));
      reload();
      return true;
    } catch (err) {
      if (!isStaleError(err)) return false;
      reload();
      return true;
    }
  };

  const openWork = async (row: OutboundOrderRow, action: RowAction) => {
    try {
      if (action.endpoint) await request.post(`/outbound-orders/${row.id}/${action.endpoint}`);
      if (action.modal === 'pick') setPickFor(row.id);
      if (action.modal === 'pack') setPackFor(row.id);
      if (action.modal === 'ship') setShipFor(row);
      if (action.modal === 'exception') setExceptionFor(row);
      if (action.modal === 'override-pricing') {
        overrideForm.resetFields();
        setOverridePricingFor(row);
      }
      if (action.modal === 'resolve') {
        const res: any = await request.get(`/outbound-orders/${row.id}`);
        const open = (res?.data as OrderDetail | undefined)?.exceptions?.find((e) => e.status === 'OPEN');
        if (open) setResolving({ exceptionId: open.id, orderNo: row.orderNo, stage: open.stage });
        else {
          message.info(UI_STALE_NOTE);
          reload();
        }
      }
    } catch (err) {
      if (isStaleError(err)) reload();
    }
  };

  const renderRowActionControls = (row: OutboundOrderRow, compact = false) => {
    const actions = (ACTIONS[row.status] ?? []).filter((a) => !a.perm || canDoAction(a.perm, role));
    return (
      <div className="flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
        {actions.map((a) =>
          a.modal ? (
            <button
              key={a.key}
              type="button"
              onClick={() => openWork(row, a)}
              className={`border-0 bg-transparent p-0 text-[12px] font-semibold hover:underline cursor-pointer ${
                a.danger ? 'text-v4-red' : 'text-v4-primary'
              }`}
            >
              {tr(a.en, a.zh)}
            </button>
          ) : (
            <Popconfirm
              key={a.key}
              title={tr(`Confirm "${a.en}"?`, `确认执行「${a.zh}」？`)}
              onConfirm={() => runAction(row.id, a.endpoint!)}
              okText={tr('Confirm', '确认')}
              cancelText={tr('Cancel', '取消')}
            >
              <button
                type="button"
                className={`border-0 bg-transparent p-0 text-[12px] font-semibold hover:underline cursor-pointer ${
                  a.danger ? 'text-v4-red' : 'text-v4-primary'
                }`}
              >
                {tr(a.en, a.zh)}
              </button>
            </Popconfirm>
          ),
        )}
        {!compact && (
          <button
            type="button"
            onClick={() => openDetail(row.id)}
            className="border-0 bg-transparent p-0 text-[12px] font-medium text-v4-muted hover:text-v4-primary cursor-pointer"
          >
            {tr('Details', '详情')}
          </button>
        )}
      </div>
    );
  };

  const columns: V4Column<OutboundOrderRow>[] = [
    {
      key: 'orderNo',
      title: tr('Order No', '出库单号'),
      dataIndex: 'orderNo',
      width: 175,
      sortable: true,
      mono: true,
      render: (row) => (
        <button
          type="button"
          onClick={() => openDetail(row.id)}
          className="border-0 bg-transparent p-0 v4-mono font-semibold text-v4-heading hover:text-v4-primary cursor-pointer text-left"
        >
          {row.orderNo}
        </button>
      ),
    },
    {
      key: 'customerName',
      title: tr('Customer', '客户名称'),
      dataIndex: 'customerName',
      sortable: true,
      render: (row) => <span className="font-medium text-v4-ink">{row.customerName || '—'}</span>,
    },
    {
      key: 'totalItems',
      title: tr('Units', 'SKU件数'),
      dataIndex: 'totalItems',
      align: 'right',
      width: 85,
      sortable: true,
      mono: true,
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      dataIndex: 'status',
      width: 130,
      sortable: true,
      render: (row) => {
        const meta = STATUS_META[row.status] ?? { en: row.status, zh: row.status, tone: 'neutral' as V4Tone };
        return <V4StatusPill label={tr(meta.en, meta.zh)} tone={meta.tone} />;
      },
    },
    {
      key: 'shipByDeadlineAt',
      title: tr('Ship SLA', '发货时效'),
      width: 150,
      render: (row) => {
        if (!row.shipByDeadlineAt && !row.platformChannel) {
          return <span className="text-v4-muted">—</span>;
        }
        const terminal = ['SHIPPED', 'SIGNED', 'CANCELLED'].includes(row.status);
        let slaPill: React.ReactNode = null;
        if (row.shipByDeadlineAt) {
          const hrsLeft = (new Date(row.shipByDeadlineAt).getTime() - Date.now()) / 3_600_000;
          if (terminal) {
            slaPill = <span className="v4-mono text-[11px] text-v4-muted">{fmtDate(row.shipByDeadlineAt).slice(5, 16)}</span>;
          } else if (hrsLeft <= 0) {
            slaPill = <V4StatusPill label={tr('SLA Overdue', '已超SLA')} tone="red" showDot={false} />;
          } else if (hrsLeft < 4) {
            slaPill = <V4StatusPill label={`${hrsLeft.toFixed(1)}h`} tone="red" showDot={false} />;
          } else if (hrsLeft < 12) {
            slaPill = <V4StatusPill label={`${Math.ceil(hrsLeft)}h`} tone="amber" showDot={false} />;
          } else {
            slaPill = <V4StatusPill label={`${Math.ceil(hrsLeft)}h`} tone="neutral" showDot={false} />;
          }
        }
        return (
          <div className="flex flex-col gap-0.5">
            {slaPill}
            {row.platformChannel && (
              <span className="text-[11px] font-medium text-v4-muted">{row.platformChannel}</span>
            )}
          </div>
        );
      },
    },
    {
      key: 'recipientName',
      title: tr('Recipient', '收件人'),
      width: 120,
      render: (r) => <span className="text-v4-ink">{r.recipientName || '—'}</span>,
    },
    {
      key: 'carrier',
      title: tr('Carrier', '承运商'),
      width: 110,
      render: (r) => <span className="text-v4-ink">{r.carrier || '—'}</span>,
    },
    {
      key: 'trackingNo',
      title: tr('Tracking No', '跟踪号'),
      width: 155,
      mono: true,
      render: (r) => <span className="v4-mono text-[12px] text-v4-muted">{r.trackingNo || '—'}</span>,
    },
    {
      key: 'fee',
      title: tr('Fee', '费用'),
      align: 'right',
      width: 85,
      mono: true,
      render: (r) => <span className="v4-mono text-v4-ink">{r.fee ?? '—'}</span>,
    },
    {
      key: 'createdAt',
      title: tr('Created', '创建时间'),
      dataIndex: 'createdAt',
      width: 150,
      sortable: true,
      mono: true,
      render: (r) => <span className="v4-mono text-[12px] text-v4-muted">{fmtDate(r.createdAt)}</span>,
    },
    {
      key: 'ops',
      title: tr('Workflow', '操作'),
      width: 245,
      render: (row) => renderRowActionControls(row),
    },
  ];

  const getRowActions = (row: OutboundOrderRow): V4RowActionItem[] => [
    {
      key: 'view',
      label: tr('View Details', '查看详情'),
      onClick: () => openDetail(row.id),
    },
    {
      key: 'print',
      label: tr('Print Pick Slip', '打印拣货单'),
      onClick: () => {
        message.info(tr(`Preparing pick slip for ${row.orderNo}`, `正在准备 ${row.orderNo} 拣货单`));
      },
    },
  ];

  const pendingAllocatedCount = rows.filter((r) =>
    ['PENDING', 'ALLOCATED', 'WAVE_ASSIGNED'].includes(r.status),
  ).length;
  const activeFloorCount = rows.filter((r) => ['PICKING', 'PICKED', 'PACKING'].includes(r.status)).length;
  const shippedCount = rows.filter((r) => ['PACKED', 'SHIPPED', 'SIGNED'].includes(r.status)).length;
  const exceptionOrders = rows.filter((r) => r.status === 'EXCEPTION');

  return (
    <div className="flex flex-col gap-5">
      <V4PageHeader
        title={tr('Outbound Orders', '出库订单管理')}
        subtitle={tr(
          'End-to-end fulfillment pipeline: Allocate → Pick → Pack → Ship',
          '管理出库单据全流程：分配 → 拣货 → 打包 → 发货',
        )}
        badge={<V4StatusPill label={`${total} ${tr('orders', '单')}`} tone="primary" showDot={false} />}
        extra={
          <>
            <V4Segmented<'list' | 'board'>
              value={viewMode}
              onChange={setViewMode}
              options={[
                { value: 'list', label: tr('List', '列表视图') },
                { value: 'board', label: tr('Board', '看板视图') },
              ]}
            />
            <Phase1OrderTools
              onReloadOrders={() => fetchOutbound()}
              activeFilters={{
                orderNo,
                customerName,
                status: statusFilter,
              }}
              selectedOrderIds={selectedOrderIds}
              visibleOrders={rows.map((r) => ({
                id: r.id,
                orderNo: r.orderNo,
                trackingNo: r.trackingNo,
                carrier: r.carrier,
              }))}
            />
            {role !== 'FINANCE' && (
              <V4ExportButton
                entityType="ORDER_LABEL_BATCH"
                supportedFormats={['PDF', 'ZIP']}
                defaultFormat="PDF"
                selectedIds={selectedOrderIds}
                onSubmitted={() => setSelectedOrderIds([])}
                filters={{
                  orderNo: orderNo || undefined,
                  customerName: customerName || undefined,
                  status: statusFilter || undefined,
                }}
                label={tr('Batch Export Labels', '批量导出面单')}
              />
            )}
            {canSplitMerge && (
              <button
                type="button"
                onClick={() => setMergeOpen(true)}
                className="v4-btn-ghost"
              >
                <MergeCellsOutlined />
                <span>{tr('Smart Merge', '智能合单')}</span>
              </button>
            )}
            <Authorized action="outbound.bulkImport">
              <button
                type="button"
                onClick={() => setImportOpen(true)}
                className="v4-btn-ghost"
              >
                {tr('Bulk Import', '批量导入')}
              </button>
            </Authorized>
            <Authorized action="outbound.create">
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="v4-btn-primary"
              >
                <IconPlus size={15} />
                <span>{tr('New Order', '新建出库单')}</span>
              </button>
            </Authorized>
          </>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <V4KpiCard
          icon={<IconOutbound size={22} />}
          value={pendingAllocatedCount}
          label={tr('Pending / Allocated', '待分配 / 已分配')}
          subtext={viewMode === 'board' ? tr('Loaded on board', '当前看板') : tr('Current page', '当前页')}
          tone="amber"
        />
        <V4KpiCard
          icon={<IconPda size={22} />}
          value={activeFloorCount}
          label={tr('Picking / Packing', '拣货与打包中')}
          tone="primary"
        />
        <V4KpiCard
          icon={<IconTransit size={22} />}
          value={shippedCount}
          label={tr('Packed / Shipped', '已打包 / 已发货')}
          tone="green"
        />
        <V4KpiCard
          icon={<IconAlert size={22} />}
          value={exceptionOrders.length}
          label={tr('Exceptions', '异常问题件')}
          tone={exceptionOrders.length > 0 ? 'red' : 'neutral'}
        />
      </div>

      <V4Card
        title={
          viewMode === 'list'
            ? tr('Outbound Order Queue', '出库单列表')
            : tr('Fulfillment Kanban Board', '出库履约看板')
        }
        subtitle={
          viewMode === 'board'
            ? tr(
                'Live 3-stage fulfillment flow backed by real outbound orders (up to 60 latest orders)',
                '基于真实出库单的三阶段履约看板（最多展示最新 60 单）',
              )
            : tr('Click any order number to inspect fulfillment details', '点击出库单号查看完整履约信息')
        }
      >
        <V4FilterBar
          className="mb-4"
          searchValue={orderNo}
          onSearchChange={setOrderNo}
          onSearchSubmit={handleSearch}
          searchPlaceholder={tr('Order No...', '搜索出库单号…')}
          loading={loading}
          onRefresh={reload}
          onReset={handleReset}
          filters={
            <>
              <input
                type="text"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSearch();
                }}
                placeholder={tr('Customer name', '客户名称')}
                className="v4-input w-[165px]"
              />
              <select
                aria-label={tr('Status filter', '状态筛选')}
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select"
              >
                <option value="">{tr('All Statuses', '全部状态')}</option>
                {(Object.keys(STATUS_META) as OutboundStatus[]).map((st) => (
                  <option key={st} value={st}>
                    {tr(STATUS_META[st].en, STATUS_META[st].zh)}
                  </option>
                ))}
              </select>
              <select
                aria-label={tr('SLA urgency filter', '时效紧急度')}
                value={slaUrgentHours}
                onChange={(e) => {
                  setSlaUrgentHours(e.target.value);
                  setPage(1);
                }}
                className="v4-select"
              >
                <option value="">{tr('All SLA', '全部时效')}</option>
                <option value="4">{tr('SLA ≤ 4h (Urgent)', '4小时内截止（紧急）')}</option>
                <option value="12">{tr('SLA ≤ 12h', '12小时内截止')}</option>
                <option value="24">{tr('SLA ≤ 24h', '24小时内截止')}</option>
              </select>
            </>
          }
        />

        {viewMode === 'list' ? (
          <V4DataTable<OutboundOrderRow>
            columns={columns}
            dataSource={rows}
            rowKey="id"
            loading={loading}
            rowSelection={{
              selectedKeys: selectedOrderIds,
              onChange: setSelectedOrderIds,
            }}
            rowActions={getRowActions}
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
        ) : (
          <div className="flex flex-col gap-4">
            {exceptionOrders.length > 0 && (
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] px-4 py-3 border"
                style={{
                  backgroundColor: 'var(--status-red-bg)',
                  borderColor: 'var(--status-red)',
                }}
              >
                <div className="flex items-center gap-2 text-[12.5px] font-semibold text-v4-red">
                  <IconAlert size={16} />
                  <span>
                    {tr(
                      `${exceptionOrders.length} order(s) currently in EXCEPTION state`,
                      `当前有 ${exceptionOrders.length} 张订单处于异常状态`,
                    )}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {exceptionOrders.slice(0, 6).map((ex) => (
                    <button
                      key={ex.id}
                      type="button"
                      onClick={() => openDetail(ex.id)}
                      className="v4-btn-ghost h-7 px-2.5 text-[11.5px] v4-mono"
                    >
                      {ex.orderNo}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {loading ? (
              <div className="py-16 text-center">
                <Spin />
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
                {BOARD_STAGES.map((stage) => {
                  const stageOrders = rows.filter((r) => stage.statuses.includes(r.status));
                  return (
                    <div
                      key={stage.key}
                      className="rounded-[20px] bg-v4-elevated border border-v4-border p-3.5 flex flex-col gap-3 min-h-[340px]"
                    >
                      <div className="flex items-center justify-between gap-2 px-1">
                        <div>
                          <div className="text-[14px] font-bold text-v4-heading">
                            {tr(stage.titleEn, stage.titleZh)}
                          </div>
                          <div className="text-[11px] text-v4-muted">
                            {tr(stage.subtitleEn, stage.subtitleZh)}
                          </div>
                        </div>
                        <V4StatusPill
                          label={`${stageOrders.length}`}
                          tone={stage.tone}
                          showDot={false}
                        />
                      </div>

                      {stageOrders.length === 0 ? (
                        <div className="flex-1 flex items-center justify-center py-10 text-[12px] text-v4-muted">
                          {tr('No orders in this stage', '该阶段暂无订单')}
                        </div>
                      ) : (
                        <div className="flex flex-col gap-2.5 max-h-[600px] overflow-y-auto pr-0.5">
                          {stageOrders.map((order) => {
                            const meta = STATUS_META[order.status] ?? {
                              en: order.status,
                              zh: order.status,
                              tone: 'neutral' as V4Tone,
                            };
                            return (
                              <div
                                key={order.id}
                                onClick={() => openDetail(order.id)}
                                className="rounded-[16px] border border-v4-border p-3.5 cursor-pointer transition-all hover:-translate-y-0.5"
                                style={{
                                  backgroundColor: 'var(--bg-card)',
                                  boxShadow: 'var(--row-shadow)',
                                }}
                              >
                                <div className="flex items-center justify-between gap-2 mb-2">
                                  <span className="v4-mono text-[12.5px] font-bold text-v4-heading truncate">
                                    {order.orderNo}
                                  </span>
                                  <V4StatusPill label={tr(meta.en, meta.zh)} tone={meta.tone} />
                                </div>

                                <div className="text-[12.5px] font-medium text-v4-ink truncate">
                                  {order.customerName}
                                </div>

                                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-v4-muted">
                                  <span className="v4-mono">
                                    {order.totalItems} {tr('pcs', '件')}
                                  </span>
                                  {order.carrier && <span>{order.carrier}</span>}
                                  {order.recipientName && (
                                    <span className="truncate max-w-[120px]">{order.recipientName}</span>
                                  )}
                                  {order.fee && <span className="v4-mono font-semibold text-v4-ink">${order.fee}</span>}
                                </div>

                                {order.trackingNo && (
                                  <div className="mt-1.5 v4-mono text-[11px] text-v4-muted truncate">
                                    {order.trackingNo}
                                  </div>
                                )}

                                <div className="mt-3 pt-2.5 border-t border-v4-border flex items-center justify-between gap-2">
                                  {renderRowActionControls(order, true)}
                                  <span className="v4-mono text-[10.5px] text-v4-muted shrink-0">
                                    {fmtDate(order.createdAt).slice(5, 16)}
                                  </span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </V4Card>

      <Drawer
        title={
          detailData
            ? `${tr('Outbound Order', '出库单')} ${detailData.orderNo}`
            : tr('Order Details', '出库单详情')
        }
        extra={
          canSplitMerge && detailData && SAFE_SPLIT_MERGE_STATUSES.has(detailData.status) ? (
            <Button
              size="small"
              icon={<SplitCellsOutlined />}
              onClick={() =>
                setSplitTarget({
                  id: detailData.id,
                  orderNo: detailData.orderNo,
                  items: (detailData.items ?? [])
                    .filter((it) => Boolean(it.productId))
                    .map((it) => ({
                      productId: it.productId as string,
                      sku: it.sku,
                      productName: it.productName,
                      requiredQty: it.requiredQty,
                    })),
                })
              }
            >
              {tr('Split Order', '拆单')}
            </Button>
          ) : null
        }
        width="min(760px, 100vw)"
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
      >
        {detailLoading ? (
          <div className="py-16 text-center">
            <Spin />
          </div>
        ) : !detailData ? (
          <Empty description={tr('No data available', '暂无数据')} />
        ) : (
          <div className="flex flex-col gap-4">
            <Descriptions size="small" column={2} bordered title={tr('Basic Info', '基本信息')}>
              <Descriptions.Item label={tr('Order No', '出库单号')}>
                <span className="v4-mono font-semibold">{detailData.orderNo}</span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Customer', '客户')}>{detailData.customerName}</Descriptions.Item>
              <Descriptions.Item label={tr('Status', '状态')}>
                <V4StatusPill
                  label={tr(
                    STATUS_META[detailData.status as OutboundStatus]?.en ?? detailData.status,
                    STATUS_META[detailData.status as OutboundStatus]?.zh ?? detailData.status,
                  )}
                  tone={STATUS_META[detailData.status as OutboundStatus]?.tone ?? 'neutral'}
                />
              </Descriptions.Item>
              <Descriptions.Item label={tr('Warehouse', '海外仓')}>
                {fmtDetail('warehouseCode', detailData.warehouseCode, isEn)}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Warehouse Address', '仓库地址')}>
                {fmtDetail('warehouseAddress', detailData.warehouseAddress, isEn)}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Total Units', '产品总数')}>
                <span className="v4-mono font-semibold">{detailData.totalProductCount}</span>
              </Descriptions.Item>
            </Descriptions>

            {DETAIL_GROUPS.map((g) => (
              <Descriptions
                key={g.titleEn}
                size="small"
                column={2}
                bordered
                title={tr(g.titleEn, g.titleZh)}
              >
                {g.fields.map((f) => (
                  <Descriptions.Item key={f.key} label={tr(f.en, f.zh)}>
                    {fmtDetail(f.key, detailData[f.key], isEn)}
                  </Descriptions.Item>
                ))}
              </Descriptions>
            ))}

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <div className="text-[13px] font-semibold text-v4-heading">
                  {tr('Carrier Rate-Shop & Labels', '尾程比价与面单记录')}
                </div>
                {detailData.status !== 'CANCELLED' && (
                  <Space size={8}>
                    <Select
                      size="small"
                      allowClear
                      style={{ width: 200 }}
                      value={selectedCarrierAccountId}
                      onChange={setSelectedCarrierAccountId}
                      placeholder={tr('Auto carrier account', '自动选择打单账号')}
                      options={carrierAccounts.map((a) => ({
                        value: a.id,
                        label: `${a.code} (${a.adapterType}${a.ownerType === 'CUSTOMER' ? '·BYOA' : ''})`,
                      }))}
                    />
                    <Button
                      size="small"
                      type="primary"
                      onClick={() => void handleRateShop(detailData.id, selectedCarrierAccountId)}
                    >
                      {tr('Rate-Shop & Buy Label', '一键比价购单')}
                    </Button>
                  </Space>
                )}
              </div>
              <Table
                rowKey="id"
                dataSource={detailLabels}
                pagination={false}
                size="small"
                locale={{ emptyText: tr('No labels yet', '暂无面单记录') }}
                columns={[
                  {
                    title: tr('Tracking / Service', '跟踪号 / 渠道'),
                    render: (_: unknown, r: any) => (
                      <div>
                        <div className="v4-mono font-semibold">{r.trackingNo || r.fileName}</div>
                        <div className="text-[11px] text-v4-muted">
                          {r.carrier || '—'}{r.serviceLevel ? ` · ${r.serviceLevel}` : ''} · {r.format}
                        </div>
                      </div>
                    ),
                  },
                  {
                    title: tr('Source', '来源'),
                    dataIndex: 'source',
                    width: 105,
                    render: (v: string) => <Tag color={v === 'CARRIER_API' ? 'purple' : 'default'}>{v}</Tag>,
                  },
                  {
                    title: tr('Quoted Cost', '底价成本'),
                    width: 105,
                    render: (_: unknown, r: any) =>
                      r.carrierQuotedCost != null ? (
                        <span className="v4-mono">{Number(r.carrierQuotedCost).toFixed(2)} {r.costCurrency || ''}</span>
                      ) : (
                        '—'
                      ),
                  },
                  {
                    title: tr('Status', '状态'),
                    dataIndex: 'status',
                    width: 110,
                    render: (v: string, r: any) => (
                      <div>
                        <Tag
                          color={
                            v === 'REFUNDED' || v === 'VOIDED'
                              ? 'default'
                              : v === 'VOID_FAILED'
                                ? 'red'
                                : v === 'VOID_REQUESTED'
                                  ? 'gold'
                                  : 'green'
                          }
                        >
                          {v || 'ACTIVE'}
                        </Tag>
                        {r.voidError && <div className="text-[11px] text-rose-500">{r.voidError}</div>}
                      </div>
                    ),
                  },
                  {
                    title: tr('Action', '操作'),
                    width: 105,
                    render: (_: unknown, r: any) =>
                      r.source === 'CARRIER_API' &&
                      r.externalShipmentId &&
                      (r.status === 'ACTIVE' || r.status === 'VOID_FAILED' || !r.status) ? (
                        <Popconfirm
                          title={tr('Void this carrier label and request postage refund?', '确认向承运商作废该面单并申请邮资退款？')}
                          onConfirm={() => void handleVoidLabel(r.id, detailData.id)}
                        >
                          <Button size="small" danger loading={voidingLabelId === r.id}>
                            {r.status === 'VOID_FAILED' ? tr('Retry Void', '重试作废') : tr('Void', '作废')}
                          </Button>
                        </Popconfirm>
                      ) : (
                        '—'
                      ),
                  },
                ]}
              />
            </div>

            <div>
              <div className="text-[13px] font-semibold text-v4-heading mb-2">
                {tr('Line Items', '商品明细')}
              </div>
              <Table
                rowKey="sku"
                dataSource={detailData.items ?? []}
                pagination={false}
                size="small"
                scroll={{ x: 'max-content' }}
                columns={[
                  {
                    title: 'SKU / SKU ID',
                    dataIndex: 'sku',
                    render: (v, r) => (
                      <div>
                        <div className="v4-mono font-semibold">{v}</div>
                        {r.externalSkuId && (
                          <div className="v4-mono text-[11px] text-v4-muted">ID: {r.externalSkuId}</div>
                        )}
                      </div>
                    ),
                  },
                  {
                    title: tr('Product (ZH/EN)', '品名 (中/英)'),
                    dataIndex: 'productName',
                    render: (v, r) => (
                      <div>
                        <div>{r.nameZh || v || '—'}</div>
                        {r.nameEn && <div className="text-[11px] text-v4-muted">{r.nameEn}</div>}
                      </div>
                    ),
                  },
                  { title: tr('Req', '需求'), dataIndex: 'requiredQty', width: 60 },
                  { title: tr('Picked', '已拣'), dataIndex: 'pickedQty', width: 60 },
                  { title: tr('Packed', '已打包'), dataIndex: 'packedQty', width: 68 },
                  {
                    title: tr('Shipped', '实出'),
                    dataIndex: 'shippedQty',
                    width: 64,
                    render: (v) => <span className="v4-mono font-semibold">{v ?? 0}</span>,
                  },
                  {
                    title: tr('Declared', '申报价值'),
                    dataIndex: 'declaredValue',
                    width: 100,
                    render: (v, r) =>
                      v != null ? (
                        <span className="v4-mono">
                          {v} {r.currency || 'USD'}
                        </span>
                      ) : (
                        '—'
                      ),
                  },
                  {
                    title: tr('Unit Wt', '单品重'),
                    dataIndex: 'productWeight',
                    width: 84,
                    render: (v, r) => (v != null ? `${v} ${r.weightUnit || 'kg'}` : '—'),
                  },
                  {
                    title: tr('Bag', '物流袋'),
                    dataIndex: 'hasShippingBag',
                    width: 66,
                    render: (v) => (v ? tr('Yes', '是') : tr('No', '否')),
                  },
                ]}
              />
            </div>

            {(detailData.exceptions?.length ?? 0) > 0 && (
              <div>
                <div className="text-[13px] font-semibold text-v4-heading mb-2">
                  {tr('Exception History', '异常记录')}
                </div>
                <Table
                  rowKey="id"
                  dataSource={detailData.exceptions}
                  pagination={false}
                  size="small"
                  columns={[
                    { title: tr('Exception No', '异常号'), dataIndex: 'exceptionNo' },
                    { title: tr('Type', '类型'), dataIndex: 'type' },
                    { title: tr('Reason', '原因'), dataIndex: 'reason' },
                    { title: tr('Status', '状态'), dataIndex: 'status' },
                  ]}
                />
              </div>
            )}
          </div>
        )}
      </Drawer>

      <CreateOrderModal open={createOpen} onClose={() => setCreateOpen(false)} onSuccess={reload} />
      <BulkImportModal open={importOpen} onClose={() => setImportOpen(false)} onSuccess={reload} />

      <Modal
        title={tr(
          `Carrier Rate-Shop · ${detailData?.orderNo ?? ''}`,
          `尾程实时比价 · ${detailData?.orderNo ?? ''}`,
        )}
        open={rateShopOpen}
        onCancel={() => setRateShopOpen(false)}
        footer={null}
        width={820}
      >
        {rateShopLoading ? (
          <div className="py-12 text-center">
            <Spin />
          </div>
        ) : !rateShopResult ? (
          <Empty description={tr('No rate quotes returned', '未获取到渠道报价')} />
        ) : rateShopResult.isAutoShop ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-v4-muted">
              <div className="flex flex-wrap items-center gap-2">
                <Tag color="geekblue">{tr('Multi-Account Auto Rate-Shop', '多账号+底价卡智能比价')}</Tag>
                <span>{tr('Accounts Queried', '并发询价账号')}: {rateShopResult.accountsQueried}</span>
                {rateShopResult.comparisonCurrency && (
                  <Tag color="cyan" className="v4-mono">
                    {tr('Ranked in', '折算比价币种')}: {rateShopResult.comparisonCurrency}
                  </Tag>
                )}
                {rateShopResult.hasBatteryOrHazmat && (
                  <Tag color="red">{tr('Battery / Hazmat — Air Filtered', '含电池/敏感品 · 已自动过滤空运')}</Tag>
                )}
                {rateShopResult.effectiveMaxTransitDays != null && (
                  <Tag color="amber">{tr(`SLA ≤ ${rateShopResult.effectiveMaxTransitDays}d`, `时效上限 ≤ ${rateShopResult.effectiveMaxTransitDays} 天`)}</Tag>
                )}
              </div>
              {detailData && rateShopResult.recommended?.source === 'CARRIER_API' && (
                <Button
                  size="small"
                  type="primary"
                  onClick={() => void handleRateShop(detailData.id, undefined, true)}
                >
                  {tr('Auto-Buy Best Quote', '一键自动买最优单')}
                </Button>
              )}
            </div>
            <Table
              rowKey={(q: any) => `${q.carrierAccountId ?? 'card'}-${q.rateId}`}
              size="small"
              pagination={false}
              dataSource={rateShopResult.eligibleQuotes ?? []}
              columns={[
                {
                  title: tr('Carrier / Account', '承运商 / 账号'),
                  render: (_: unknown, q: any) => (
                    <div>
                      <div className="flex items-center gap-1">
                        <Tag color="purple">{q.carrier}</Tag>
                        {q.isRecommended && <Tag color="green">{tr('Best #1', '最优推荐')}</Tag>}
                        {q.ownerType === 'CUSTOMER' && <Tag color="gold">BYOA</Tag>}
                      </div>
                      <div className="text-[11px] text-v4-muted">{q.carrierAccountCode} ({q.adapter})</div>
                    </div>
                  ),
                },
                { title: tr('Service', '服务渠道'), dataIndex: 'serviceName' },
                {
                  title: tr('ETA', '时效'),
                  dataIndex: 'estimatedDays',
                  width: 65,
                  render: (v: number | null) => (v != null ? `${v}d` : '—'),
                },
                {
                  title: tr('Cost / Sell', '底价 / 建议售价'),
                  width: 155,
                  render: (_: unknown, q: any) => (
                    <div className="v4-mono text-[12px]">
                      <div className="font-semibold">{Number(q.landedCost).toFixed(2)} {q.currency}</div>
                      {q.comparisonCurrency && q.currency !== q.comparisonCurrency && q.normalizedCost != null && (
                        <div className="text-[11px] text-v4-primary">
                          ≈ {Number(q.normalizedCost).toFixed(2)} {q.comparisonCurrency}
                        </div>
                      )}
                      <div className="text-[11px] text-v4-muted">
                        {q.ownerType === 'CUSTOMER'
                          ? tr('BYOA ($0 freight)', '自有账号(免运费)')
                          : `${tr('Sell', '售价')}: ${Number(q.estimatedSellPrice).toFixed(2)} (+${Number(q.estimatedMargin).toFixed(2)})`}
                      </div>
                    </div>
                  ),
                },
                {
                  title: tr('Action', '操作'),
                  width: 110,
                  render: (_: unknown, q: any) =>
                    q.source === 'CARRIER_API' ? (
                      <Button
                        size="small"
                        type={q.isRecommended ? 'primary' : 'default'}
                        loading={buyingRateId === q.rateId}
                        onClick={() => detailData && void handleBuyRate(detailData.id, q)}
                      >
                        {tr('Buy Label', '选此购单')}
                      </Button>
                    ) : (
                      <Tag>{tr('Cost Ref', '底价参考')}</Tag>
                    ),
                },
              ]}
            />
            {(rateShopResult.fxWarnings ?? []).length > 0 && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11.5px] text-amber-800">
                {tr('FX Notice: ', '汇率提示：')}
                {rateShopResult.fxWarnings.join(' · ')}
              </div>
            )}
            {(rateShopResult.excludedQuotes ?? []).length > 0 && (
              <div className="rounded-lg border border-v4-border bg-v4-elevated px-3 py-2 text-[11.5px] text-v4-muted">
                {tr(
                  `Excluded ${rateShopResult.excludedQuotes.length} non-compliant/slow quote(s): `,
                  `已自动剔除 ${rateShopResult.excludedQuotes.length} 个不合规或超 SLA 渠道：`,
                )}
                {rateShopResult.excludedQuotes
                  .slice(0, 4)
                  .map((x: any) => `${x.carrier} ${x.serviceName} (${x.excludeReason})`)
                  .join(' · ')}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-v4-muted">
              <Tag color="blue">{rateShopResult.adapter}</Tag>
              <span>{tr('Account', '账号')}: <code className="v4-mono">{rateShopResult.carrierAccountCode}</code></span>
              <Tag color={rateShopResult.ownerType === 'CUSTOMER' ? 'gold' : 'green'}>
                {rateShopResult.ownerType === 'CUSTOMER'
                  ? tr('BYOA Customer Account (No Freight Billed)', '货主自有账号（免收运费）')
                  : tr('Warehouse Account', '仓主账号')}
              </Tag>
              <span>{tr('Parcels', '包裹数')}: {rateShopResult.parcelCount}</span>
              <span>{tr('Customs Items', '申报品项')}: {rateShopResult.customsItemCount}</span>
            </div>
            <Table
              rowKey="rateId"
              size="small"
              pagination={false}
              dataSource={rateShopResult.quotes ?? []}
              columns={[
                { title: tr('Carrier', '承运商'), dataIndex: 'carrier', width: 110, render: (v: string) => <Tag color="purple">{v}</Tag> },
                { title: tr('Service', '服务渠道'), dataIndex: 'serviceName' },
                {
                  title: tr('Est. Days', '预估时效'),
                  dataIndex: 'estimatedDays',
                  width: 95,
                  render: (v: number | null) => (v != null ? `${v}d` : '—'),
                },
                {
                  title: tr('Rate', '底价'),
                  width: 115,
                  render: (_: unknown, q: any) => (
                    <span className="v4-mono font-semibold">
                      {Number(q.amount).toFixed(2)} {q.currency}
                    </span>
                  ),
                },
                {
                  title: tr('Action', '操作'),
                  width: 115,
                  render: (_: unknown, q: any) => (
                    <Button
                      size="small"
                      type="primary"
                      loading={buyingRateId === q.rateId}
                      onClick={() => detailData && void handleBuyRate(detailData.id, q)}
                    >
                      {tr('Buy Label', '选此购单')}
                    </Button>
                  ),
                },
              ]}
            />
          </div>
        )}
      </Modal>

      {/* maskClosable off: a stray click must not close a scan session. */}
      <Modal
        title={tr('Scan Picking', '扫码拣货')}
        open={!!pickFor}
        onCancel={closePanels}
        footer={null}
        width={900}
        maskClosable={false}
        destroyOnHidden
      >
        {pickFor && (
          <PickPanel
            orderId={pickFor}
            onCompleted={(ordNo) => {
              message.success(tr(`${ordNo} picking completed`, `${ordNo} 拣货完成`));
              closePanels();
            }}
            onStale={onPanelStale}
          />
        )}
      </Modal>
      <Modal
        title={tr('Scan Packing', '扫码打包')}
        open={!!packFor}
        onCancel={closePanels}
        footer={null}
        width={900}
        maskClosable={false}
        destroyOnHidden
      >
        {packFor && (
          <PackPanel
            orderId={packFor}
            onCompleted={(ordNo) => {
              message.success(tr(`${ordNo} packing completed`, `${ordNo} 打包完成`));
              closePanels();
            }}
            onStale={onPanelStale}
          />
        )}
      </Modal>
      <ShipModal order={shipFor} onClose={() => setShipFor(null)} onChanged={reload} />
      <SmartMergeModal
        open={mergeOpen}
        onClose={() => setMergeOpen(false)}
        onMerged={() => {
          setMergeOpen(false);
          reload();
        }}
      />
      <SplitOrderModal
        open={!!splitTarget}
        orderId={splitTarget?.id ?? null}
        orderNo={splitTarget?.orderNo ?? ''}
        items={splitTarget?.items ?? []}
        onClose={() => setSplitTarget(null)}
        onSplitSuccess={() => {
          setSplitTarget(null);
          setDetailOpen(false);
          reload();
        }}
      />
      <ResolveExceptionModal target={resolving} onClose={() => setResolving(null)} onChanged={reload} />
      <ReasonModal
        open={!!exceptionFor}
        title={
          exceptionFor
            ? tr(`Flag Exception · ${exceptionFor.orderNo}`, `标记异常 ${exceptionFor.orderNo}`)
            : tr('Flag Exception', '标记异常')
        }
        types={exceptionFor?.status === 'SHIPPED' ? POST_SHIP_EXCEPTION_TYPES : EXCEPTION_TYPES}
        typeLabel={tr('Exception Type', '异常类型')}
        label={tr('Exception Notes (Optional)', '异常说明（选填）')}
        onSubmit={submitException}
        onClose={() => setExceptionFor(null)}
      />
      <Modal
        open={!!overridePricingFor}
        title={
          overridePricingFor
            ? tr(`Manual Pricing Override · ${overridePricingFor.orderNo}`, `财务核价特批放行 · ${overridePricingFor.orderNo}`)
            : tr('Manual Pricing Override', '财务核价特批放行')
        }
        confirmLoading={overrideSubmitting}
        onCancel={() => setOverridePricingFor(null)}
        onOk={async () => {
          if (!overridePricingFor) return;
          const v = await overrideForm.validateFields();
          setOverrideSubmitting(true);
          try {
            await request.post(`/outbound-orders/${overridePricingFor.id}/override-pricing-hold`, {
              manualFreezeAmount: Number(v.manualFreezeAmount),
              reason: v.reason,
            });
            message.success(tr('Pricing hold overridden & allocated', '已人工核定冻结额并分配库存'));
            setOverridePricingFor(null);
            reload();
          } catch {
            // interceptor handles toast
          } finally {
            setOverrideSubmitting(false);
          }
        }}
        destroyOnHidden
      >
        <Form form={overrideForm} layout="vertical">
          <Form.Item
            name="manualFreezeAmount"
            label={tr('Authorized Freeze Amount', '人工核定预冻结金额')}
            rules={[{ required: true, type: 'number', min: 0, message: tr('Enter amount ≥ 0', '请输入 ≥ 0 的金额') }]}
          >
            <InputNumber min={0} precision={2} style={{ width: '100%' }} placeholder="0.00" />
          </Form.Item>
          <Form.Item
            name="reason"
            label={tr('Override Reason (Audited)', '特批原因（写入审计日志）')}
            rules={[{ required: true, message: tr('Reason is required', '请填写特批原因') }]}
          >
            <Input.TextArea rows={3} maxLength={500} placeholder={tr('e.g. Confirmed custom freight quote with customer', '例如：已与客户书面确认大件专车报价')} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default OutboundList;
