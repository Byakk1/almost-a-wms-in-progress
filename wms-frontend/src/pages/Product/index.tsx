import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Col,
  Descriptions,
  Divider,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Row,
  Select,
  Switch,
  Table,
  Tabs,
  Tag,
  Upload,
} from 'antd';
import { ImportOutlined, PrinterOutlined } from '@ant-design/icons';
import request from '../../utils/request';
import { useCan } from '../../router/permissions';
import { message, modal } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import { useSystemModules } from '../../contexts/SystemModulesContext';
import BarcodeBatchModal from '../../components/v4/BarcodeBatchModal';
import {
  V4Card,
  V4DataTable,
  V4FilterBar,
  V4PageHeader,
  V4StatusPill,
  IconPlus,
  type V4Column,
} from '../../components/v4';

const { Option } = Select;

interface Battery {
  batteryType?: string;
  cellOrPack?: string;
  batteryModel?: string;
  quantity?: number;
  weightGrams?: number;
  capacityMah?: number;
  voltageV?: number;
  lithiumContentG?: number;
  packageMaterial?: string;
  packaging?: string;
  chargeStatus?: string;
  otherDesc?: string;
  carryingLabel?: string;
  unCode?: string;
  msdsFileList?: string;
}

interface Product {
  id: string;
  sku: string;
  externalSkuId?: string | null;
  name: string;
  nameZh?: string;
  nameEn?: string;
  customerId: string;
  customerName?: string;
  barcode?: string;
  unit?: string;
  safetyStock?: number;
  weight?: number;
  weightUnit?: string;
  length?: number;
  width?: number;
  height?: number;
  dimensionUnit?: string;
  hsCode?: string;
  originCountry?: string;
  declaredValue?: number;
  actualValue?: number;
  currency?: string;
  material?: string;
  usage?: string;
  brand?: string;
  supplier?: string;
  model?: string;
  itemType?: string;
  hasShippingBag?: boolean;
  packagingAttr?: string;
  salesUrl?: string;
  catalogue?: string;
  warehouseCodes?: string;
  remark?: string;
  batteryConfig?: string;
  otherAttrs?: string;
  isHazardous?: boolean;
  hazardCode?: string;
  prop65?: boolean;
  isFood?: boolean;
  isRefrigerated?: boolean;
  hasSerialNumber?: boolean;
  isLotControlled?: boolean;
  isExpiryControlled?: boolean;
  minShelfLifeDays?: number | null;
  battery?: Battery | null;
  createdAt: string;
}

interface DictItem {
  id: string;
  category: string;
  code: string;
  label: string;
  labelEn?: string;
}

const DICT_CATEGORIES = [
  'BATTERY_CONFIG', 'BATTERY_TYPE', 'CELL_OR_PACK', 'CHARGE_STATUS',
  'PACKAGE_MATERIAL', 'PACKAGING', 'CARRYING_LABEL', 'ITEM_TYPE',
  'CATALOGUE', 'OTHER_ATTRS', 'WEIGHT_UNIT', 'DIMENSION_UNIT', 'CURRENCY',
];

const BATTERY_PRESENT_LABELS = ['内置电池', '配套电池', '纯电池'];

const ProductManage: React.FC = () => {
  const { locale, tr } = useI18n();
  const { billingEnabled, defaultCustomerId } = useSystemModules();
  const hideCustomerField = !billingEnabled && Boolean(defaultCustomerId);
  const [barcodeOpen, setBarcodeOpen] = useState(false);
  const canWrite = useCan('product.write');

  const [rows, setRows] = useState<Product[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);
  const [skuFilter, setSkuFilter] = useState('');
  const [nameFilter, setNameFilter] = useState('');
  const [customerFilter, setCustomerFilter] = useState('');

  const [editModal, setEditModal] = useState<{ open: boolean; mode: 'create' | 'edit'; row?: Product }>({
    open: false,
    mode: 'create',
  });
  const [detailDrawer, setDetailDrawer] = useState<Product | null>(null);
  const [productSerials, setProductSerials] = useState<any[]>([]);
  const [importModal, setImportModal] = useState<{ open: boolean; customerId?: string }>({ open: false });

  useEffect(() => {
    if (!detailDrawer?.id) {
      setProductSerials([]);
      return;
    }
    request
      .get('/serials', { params: { productId: detailDrawer.id } })
      .then((res: any) => setProductSerials(Array.isArray(res?.data) ? res.data : []))
      .catch(() => setProductSerials([]));
  }, [detailDrawer?.id]);
  const [form] = Form.useForm();
  const [dicts, setDicts] = useState<Record<string, DictItem[]>>({});
  const [customers, setCustomers] = useState<{ id: string; name: string }[]>([]);

  const watchBatteryConfig = Form.useWatch('batteryConfig', form);
  const watchBatteryType = Form.useWatch(['battery', 'batteryType'], form);
  const watchHazardous = Form.useWatch('isHazardous', form);
  const batteryPresent = !!watchBatteryConfig && BATTERY_PRESENT_LABELS.includes(watchBatteryConfig);

  useEffect(() => {
    Promise.all(
      DICT_CATEGORIES.map((c) =>
        request
          .get(`/dictionaries/by-category/${c}`)
          .then((r: any) => [c, r?.data || []] as const)
          .catch(() => [c, []] as const)
      )
    ).then((entries) => {
      const map: Record<string, DictItem[]> = {};
      entries.forEach(([k, v]) => {
        map[k] = v as DictItem[];
      });
      setDicts(map);
    });

    request
      .get('/products/customer-options')
      .then((r: any) => setCustomers(r?.data || []))
      .catch(() => undefined);
  }, []);

  const fetchProducts = useCallback(
    async (p = page, ps = pageSize, sku = skuFilter, name = nameFilter, cid = customerFilter) => {
      setLoading(true);
      try {
        const res: any = await request.get('/products', {
          params: {
            page: p,
            pageSize: ps,
            sku: sku.trim() || undefined,
            name: name.trim() || undefined,
            customerId: cid || undefined,
          },
        });
        const list: Product[] = res?.data || [];
        setRows(list);
        setTotal(res?.pagination?.total || list.length);
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, skuFilter, nameFilter, customerFilter]
  );

  useEffect(() => {
    void fetchProducts(page, pageSize, skuFilter, nameFilter, customerFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, customerFilter]);

  const dictLabel = useCallback(
    (cat: string, storedValue?: string | null) => {
      if (!storedValue) return '—';
      const item = (dicts[cat] || []).find(
        (d) => d.label === storedValue || d.code === storedValue || d.labelEn === storedValue,
      );
      if (!item) return storedValue;
      return locale === 'en' && item.labelEn ? item.labelEn : item.label;
    },
    [dicts, locale],
  );

  const dictOptions = (cat: string) =>
    (dicts[cat] || []).map((d) => (
      <Option key={d.code} value={d.label}>
        {locale === 'en' && d.labelEn ? d.labelEn : d.label}
      </Option>
    ));

  const openCreate = () => {
    form.resetFields();
    form.setFieldsValue({
      ...(hideCustomerField && defaultCustomerId ? { customerId: defaultCustomerId } : {}),
      weightUnit: 'KG',
      dimensionUnit: 'CM',
      currency: 'USD',
      hasShippingBag: false,
      isHazardous: false,
      prop65: false,
      isFood: false,
      isRefrigerated: false,
      hasSerialNumber: false,
      isLotControlled: false,
      isExpiryControlled: false,
      minShelfLifeDays: undefined,
    });
    setEditModal({ open: true, mode: 'create' });
  };

  const openEdit = (row: Product) => {
    form.resetFields();
    form.setFieldsValue({
      ...row,
      otherAttrs:
        typeof row.otherAttrs === 'string'
          ? row.otherAttrs.split(',').map((s) => s.trim()).filter(Boolean)
          : Array.isArray(row.otherAttrs)
            ? row.otherAttrs
            : [],
    });
    setEditModal({ open: true, mode: 'edit', row });
  };

  const handleSave = () => {
    form
      .validateFields()
      .then(async (values) => {
        const payload = {
          ...values,
          ...(Array.isArray(values.otherAttrs)
            ? {
                otherAttrs: values.otherAttrs
                  .map((s: string) => String(s).trim())
                  .filter(Boolean)
                  .join(', '),
              }
            : {}),
        };
        try {
          if (editModal.mode === 'create') {
            await request.post('/products', payload);
            message.success(tr('Product created', '产品已创建'));
          } else if (editModal.row) {
            await request.put(`/products/${editModal.row.id}`, payload);
            message.success(tr('Product updated', '产品已更新'));
          }
          setEditModal({ open: false, mode: 'create' });
          void fetchProducts();
        } catch (err: any) {
          message.error(err?.response?.data?.message || tr('Save failed', '保存失败'));
        }
      })
      .catch(() => undefined);
  };

  const columns: V4Column<Product>[] = [
    {
      key: 'sku',
      title: 'SKU',
      dataIndex: 'sku',
      sortable: true,
      mono: true,
      render: (r) => (
        <div className="min-w-0">
          <span
            className="v4-mono inline-block rounded-full px-2.5 py-0.5 text-[12px] font-bold"
            style={{ backgroundColor: 'var(--primary-tint)', color: 'var(--primary)' }}
          >
            {r.sku}
          </span>
          {r.externalSkuId && (
            <div className="v4-mono mt-0.5 truncate text-[11px] text-v4-muted" title={r.externalSkuId}>
              ID: {r.externalSkuId}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'name',
      title: tr('Product Name', '商品名称'),
      sortable: true,
      sortValue: (r) => r.nameEn || r.nameZh || r.name || '',
      render: (r) => (
        <div className="min-w-0 max-w-[240px]">
          <div className="truncate font-semibold text-v4-ink">{r.nameEn || r.nameZh || r.name}</div>
          {r.nameZh && r.nameEn && (
            <div className="truncate text-[11px] text-v4-muted">{r.nameZh}</div>
          )}
        </div>
      ),
    },
    {
      key: 'customerName',
      title: tr('Customer', '所属客户'),
      dataIndex: 'customerName',
    },
    {
      key: 'dims',
      title: tr('Dimensions / Weight', '尺寸 / 重量'),
      mono: true,
      render: (r) => (
        <div className="text-[12px]">
          <div>{r.length ? `${r.length}×${r.width}×${r.height} ${r.dimensionUnit || ''}` : '—'}</div>
          <div className="text-v4-muted">{r.weight ? `${r.weight} ${r.weightUnit || ''}` : '—'}</div>
        </div>
      ),
    },
    {
      key: 'safetyStock',
      title: tr('Safety Stock', '安全库存'),
      dataIndex: 'safetyStock',
      sortable: true,
      align: 'right',
      render: (r) =>
        (r.safetyStock ?? 0) > 0 ? (
          <V4StatusPill label={String(r.safetyStock)} tone="primary" showDot={false} />
        ) : (
          '—'
        ),
    },
    {
      key: 'compliance',
      title: tr('Compliance', '合规属性'),
      render: (r) => (
        <div className="flex flex-wrap gap-1.5">
          {r.batteryConfig && (
            <V4StatusPill
              label={dictLabel('BATTERY_CONFIG', r.batteryConfig)}
              tone={r.batteryConfig === '不含电池' ? 'neutral' : 'amber'}
              showDot={false}
            />
          )}
          {r.isHazardous && <V4StatusPill label={tr('Hazmat', '危险品')} tone="red" showDot={false} />}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Products & SKUs', '产品管理')}
        subtitle={tr(
          'Overseas warehouse SKU catalog supporting full 52-field trade, dimensions, battery & compliance specs',
          '海外仓商品库（完整维护 52 个尺寸、申报、电池与合规字段及 Excel 批量导入）'
        )}
      />

      <V4Card>
        <V4DataTable
          columns={columns}
          dataSource={rows}
          rowKey="id"
          loading={loading}
          toolbar={
            <V4FilterBar
              searchValue={skuFilter}
              onSearchChange={setSkuFilter}
              onSearchSubmit={() => {
                setPage(1);
                void fetchProducts(1, pageSize, skuFilter, nameFilter, customerFilter);
              }}
              searchPlaceholder={tr('Filter by SKU code...', '按 SKU 编码搜索…')}
              filters={
                <>
                  <input
                    type="text"
                    value={nameFilter}
                    onChange={(e) => setNameFilter(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        setPage(1);
                        void fetchProducts(1, pageSize, skuFilter, nameFilter, customerFilter);
                      }
                    }}
                    placeholder={tr('Product name...', '品名关键词…')}
                    className="v4-input w-[180px]"
                  />
                  <select
                    aria-label={tr('Customer', '客户')}
                    value={customerFilter}
                    onChange={(e) => {
                      setPage(1);
                      setCustomerFilter(e.target.value);
                    }}
                    className="v4-select"
                  >
                    <option value="">{tr('All Customers', '全部客户')}</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </>
              }
              onReset={() => {
                setSkuFilter('');
                setNameFilter('');
                setCustomerFilter('');
                setPage(1);
                void fetchProducts(1, pageSize, '', '', '');
              }}
              onRefresh={() => void fetchProducts()}
              loading={loading}
              extra={
                <>
                  <button
                    type="button"
                    onClick={() => setBarcodeOpen(true)}
                    className="v4-btn-ghost"
                  >
                    <PrinterOutlined />
                    <span>{tr('Print SKU Barcodes', '打印 SKU 条码')}</span>
                  </button>
                  {canWrite && (
                    <>
                      <button
                        type="button"
                        onClick={() => setImportModal({ open: true })}
                        className="v4-btn-ghost"
                      >
                        <ImportOutlined />
                        <span>{tr('Import XLSX', '批量导入')}</span>
                      </button>
                      <button type="button" onClick={openCreate} className="v4-btn-primary">
                        <IconPlus />
                        <span>{tr('New Product', '新建产品')}</span>
                      </button>
                    </>
                  )}
                </>
              }
            />
          }
          rowActions={(record) => [
            {
              key: 'view',
              label: tr('View Details', '查看详情'),
              onClick: () => setDetailDrawer(record),
            },
            ...(canWrite
              ? [
                  {
                    key: 'edit',
                    label: tr('Edit Product', '编辑产品'),
                    onClick: () => openEdit(record),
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

      {/* Create / Edit Modal (Full 4-Tab 52-Field Form Preserved) */}
      <Modal
        title={
          editModal.mode === 'create'
            ? tr('New Product', '新建产品')
            : tr(`Edit Product — ${editModal.row?.sku}`, `编辑产品 — ${editModal.row?.sku}`)
        }
        open={editModal.open}
        onOk={handleSave}
        onCancel={() => setEditModal({ open: false, mode: 'create' })}
        okText={tr('Save', '保存')}
        width={960}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" className="mt-2">
          <Tabs
            items={[
              {
                key: 'basic',
                label: tr('Basic Info', '基本信息'),
                children: (
                  <Row gutter={16}>
                    <Col span={6}>
                      <Form.Item label={tr('SKU Code', 'SKU 编码')} name="sku" rules={[{ required: true, max: 30 }]}>
                        <Input placeholder="SKU-F006" maxLength={30} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('External SKU ID', 'SKU ID (外部标识)')} name="externalSkuId" rules={[{ max: 64 }]}>
                        <Input placeholder="EXT-SKU-1001" maxLength={64} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Barcode', '条形码编号')} name="barcode" rules={[{ max: 50 }]}>
                        <Input maxLength={50} />
                      </Form.Item>
                    </Col>
                    <Col span={6} style={hideCustomerField ? { display: 'none' } : undefined}>
                      <Form.Item
                        label={tr('Customer', '所属客户')}
                        name="customerId"
                        rules={hideCustomerField ? [] : [{ required: true }]}
                      >
                        <Select placeholder={tr('Select customer', '选择客户')} showSearch optionFilterProp="children">
                          {customers.map((c) => (
                            <Option key={c.id} value={c.id}>
                              {c.name}
                            </Option>
                          ))}
                        </Select>
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item label={tr('Name (ZH)', '品名(中文)')} name="nameZh" rules={[{ required: true, max: 255 }]}>
                        <Input maxLength={255} />
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item label={tr('Name (EN)', '品名(英文)')} name="nameEn" rules={[{ required: true, max: 255 }]}>
                        <Input maxLength={255} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item
                        label={tr('Origin Country', '原产国')}
                        name="originCountry"
                        rules={[{ pattern: /^[A-Za-z]{2,3}$/, message: tr('2-3 letters', '2-3 位字母') }]}
                      >
                        <Input placeholder="CN / US" maxLength={3} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label="HS Code" name="hsCode" rules={[{ required: true, max: 20 }]}>
                        <Input maxLength={20} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Unit', '单位')} name="unit" rules={[{ max: 20 }]}>
                        <Input placeholder="pcs" maxLength={20} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Safety Stock', '安全库存阈值')} name="safetyStock">
                        <InputNumber min={0} precision={0} style={{ width: '100%' }} placeholder="0" />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Brand', '品牌')} name="brand" rules={[{ max: 50 }]}>
                        <Input maxLength={50} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Supplier', '供应商')} name="supplier" rules={[{ max: 20 }]}>
                        <Input maxLength={20} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Model', '型号')} name="model" rules={[{ max: 128 }]}>
                        <Input maxLength={128} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Item Type', '组合类型')} name="itemType">
                        <Select allowClear>{dictOptions('ITEM_TYPE')}</Select>
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Catalogue', '目录')} name="catalogue">
                        <Select allowClear>{dictOptions('CATALOGUE')}</Select>
                      </Form.Item>
                    </Col>
                    <Col span={24}>
                      <Form.Item label={tr('Sales URL', '商品链接')} name="salesUrl" rules={[{ max: 4000 }]}>
                        <Input maxLength={4000} />
                      </Form.Item>
                    </Col>
                    <Col span={24}>
                      <Form.Item label={tr('Warehouse Codes', '关联海外仓仓库代码')} name="warehouseCodes" rules={[{ max: 255 }]}>
                        <Input placeholder="WH-CA-LA, WH-UK-LON" maxLength={255} />
                      </Form.Item>
                    </Col>
                    <Col span={24}>
                      <Form.Item label={tr('Remark', '备注')} name="remark" rules={[{ max: 255 }]}>
                        <Input.TextArea maxLength={255} rows={2} />
                      </Form.Item>
                    </Col>
                  </Row>
                ),
              },
              {
                key: 'dimensions',
                label: tr('Dimensions & Customs', '尺寸/重量/申报'),
                children: (
                  <Row gutter={16}>
                    <Col span={6}>
                      <Form.Item label={tr('Weight', '预估重量')} name="weight" rules={[{ required: true }]}>
                        <InputNumber min={0} step={0.001} precision={3} style={{ width: '100%' }} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Weight Unit', '重量单位')} name="weightUnit" rules={[{ required: true }]}>
                        <Select>{dictOptions('WEIGHT_UNIT')}</Select>
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Length', '预估长度')} name="length" rules={[{ required: true }]}>
                        <InputNumber min={0} step={0.1} precision={1} style={{ width: '100%' }} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Dim Unit', '尺寸单位')} name="dimensionUnit" rules={[{ required: true }]}>
                        <Select>{dictOptions('DIMENSION_UNIT')}</Select>
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Width', '预估宽度')} name="width" rules={[{ required: true }]}>
                        <InputNumber min={0} step={0.1} precision={1} style={{ width: '100%' }} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Height', '预估高度')} name="height" rules={[{ required: true }]}>
                        <InputNumber min={0} step={0.1} precision={1} style={{ width: '100%' }} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Declared Value', '申报价值')} name="declaredValue" rules={[{ required: true }]}>
                        <InputNumber min={0} step={0.01} precision={2} style={{ width: '100%' }} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Actual Value', '实际价值')} name="actualValue">
                        <InputNumber min={0} step={0.01} precision={2} style={{ width: '100%' }} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Currency', '币种')} name="currency" rules={[{ required: true }]}>
                        <Select>{dictOptions('CURRENCY')}</Select>
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Shipping Bag', '自带物流包装')} name="hasShippingBag" valuePropName="checked">
                        <Switch />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Packaging Attr', '物流包装属性')} name="packagingAttr" rules={[{ max: 100 }]}>
                        <Input maxLength={100} />
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item label={tr('Material', '材质')} name="material" rules={[{ required: true, max: 100 }]}>
                        <Input maxLength={100} />
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item label={tr('Usage', '用途')} name="usage" rules={[{ max: 50 }]}>
                        <Input maxLength={50} />
                      </Form.Item>
                    </Col>
                  </Row>
                ),
              },
              {
                key: 'regulatory',
                label: tr('Compliance', '合规属性'),
                children: (
                  <Row gutter={16}>
                    <Col span={8}>
                      <Form.Item label={tr('Battery Config', '电池配置')} name="batteryConfig" rules={[{ required: true }]}>
                        <Select>{dictOptions('BATTERY_CONFIG')}</Select>
                      </Form.Item>
                    </Col>
                    <Col span={8}>
                      <Form.Item label={tr('Other Attributes', '其他属性')} name="otherAttrs" rules={[{ required: true }]}>
                        <Select mode="multiple" allowClear>{dictOptions('OTHER_ATTRS')}</Select>
                      </Form.Item>
                    </Col>
                    <Col span={4}>
                      <Form.Item label={tr('Hazmat', '危险品')} name="isHazardous" valuePropName="checked">
                        <Switch />
                      </Form.Item>
                    </Col>
                    <Col span={4}>
                      <Form.Item
                        label={tr('Hazard Code', '危险代码')}
                        name="hazardCode"
                        rules={[{ required: !!watchHazardous, message: tr('Required', '危险品时必填') }]}
                      >
                        <Input maxLength={20} disabled={!watchHazardous} />
                      </Form.Item>
                    </Col>
                    <Col span={4}>
                      <Form.Item label="Prop65" name="prop65" valuePropName="checked"><Switch /></Form.Item>
                    </Col>
                    <Col span={4}>
                      <Form.Item label={tr('Food', '食品')} name="isFood" valuePropName="checked"><Switch /></Form.Item>
                    </Col>
                    <Col span={4}>
                      <Form.Item label={tr('Cold Chain', '冷藏')} name="isRefrigerated" valuePropName="checked"><Switch /></Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Serial Tracked', '序列号管理')} name="hasSerialNumber" valuePropName="checked"><Switch /></Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Lot Controlled', '批次管理')} name="isLotControlled" valuePropName="checked"><Switch /></Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Expiry Controlled', '效期管理')} name="isExpiryControlled" valuePropName="checked"><Switch /></Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label={tr('Min Shelf Life (Days)', '最小剩余效期(天)')} name="minShelfLifeDays">
                        <InputNumber min={0} max={3650} precision={0} style={{ width: '100%' }} placeholder="0" />
                      </Form.Item>
                    </Col>
                  </Row>
                ),
              },
              {
                key: 'battery',
                label: `${tr('Battery Specs', '电池信息')}${batteryPresent ? ' *' : ''}`,
                disabled: !batteryPresent,
                children: (
                  <>
                    <Divider style={{ margin: '0 0 12px 0' }}>
                      {tr('Battery Config', '电池配置')}: {dictLabel('BATTERY_CONFIG', watchBatteryConfig)}
                    </Divider>
                    <Row gutter={16}>
                      <Col span={8}>
                        <Form.Item label={tr('Battery Type', '电池类型')} name={['battery', 'batteryType']} rules={[{ required: batteryPresent }]}>
                          <Select>{dictOptions('BATTERY_TYPE')}</Select>
                        </Form.Item>
                      </Col>
                      <Col span={8}>
                        <Form.Item label={tr('Cell / Pack', '电池芯/电池组')} name={['battery', 'cellOrPack']} rules={[{ required: batteryPresent }]}>
                          <Select>{dictOptions('CELL_OR_PACK')}</Select>
                        </Form.Item>
                      </Col>
                      <Col span={8}>
                        <Form.Item label={tr('Battery Model', '电池型号')} name={['battery', 'batteryModel']} rules={[{ required: batteryPresent, max: 50 }]}>
                          <Input placeholder="GB-S04-733068" maxLength={50} />
                        </Form.Item>
                      </Col>
                      <Col span={6}>
                        <Form.Item label={tr('Quantity', '电池数量')} name={['battery', 'quantity']}>
                          <InputNumber min={1} max={99999} style={{ width: '100%' }} />
                        </Form.Item>
                      </Col>
                      <Col span={6}>
                        <Form.Item label={tr('Unit Weight (g)', '单个重量(g)')} name={['battery', 'weightGrams']} rules={[{ required: batteryPresent }]}>
                          <InputNumber min={0.01} max={99999.99} step={0.01} precision={2} style={{ width: '100%' }} />
                        </Form.Item>
                      </Col>
                      <Col span={6}>
                        <Form.Item label="mAh" name={['battery', 'capacityMah']}>
                          <InputNumber min={0.01} max={99999.99} step={0.01} precision={2} style={{ width: '100%' }} />
                        </Form.Item>
                      </Col>
                      <Col span={6}>
                        <Form.Item label="Voltage (V)" name={['battery', 'voltageV']}>
                          <InputNumber min={0.01} max={99999.99} step={0.01} precision={2} style={{ width: '100%' }} />
                        </Form.Item>
                      </Col>
                      <Col span={6}>
                        <Form.Item
                          label={tr('Lithium (g)', '锂含量(g)')}
                          name={['battery', 'lithiumContentG']}
                          rules={[{ required: watchBatteryType === '锂电池(锂金属电池)' }]}
                        >
                          <InputNumber min={0} step={0.01} precision={2} style={{ width: '100%' }} />
                        </Form.Item>
                      </Col>
                      <Col span={6}>
                        <Form.Item label={tr('Pkg Material', '包装材质')} name={['battery', 'packageMaterial']} rules={[{ required: batteryPresent }]}>
                          <Select>{dictOptions('PACKAGE_MATERIAL')}</Select>
                        </Form.Item>
                      </Col>
                      <Col span={6}>
                        <Form.Item label={tr('Packaging', '电池包装')} name={['battery', 'packaging']} rules={[{ required: batteryPresent }]}>
                          <Select>{dictOptions('PACKAGING')}</Select>
                        </Form.Item>
                      </Col>
                      <Col span={6}>
                        <Form.Item label={tr('Charge Status', '充电状态')} name={['battery', 'chargeStatus']} rules={[{ required: batteryPresent }]}>
                          <Select>{dictOptions('CHARGE_STATUS')}</Select>
                        </Form.Item>
                      </Col>
                      <Col span={6}>
                        <Form.Item label={tr('Carrying Label', '携带标签')} name={['battery', 'carryingLabel']}>
                          <Select allowClear>{dictOptions('CARRYING_LABEL')}</Select>
                        </Form.Item>
                      </Col>
                      <Col span={8}>
                        <Form.Item label="UN Code" name={['battery', 'unCode']} rules={[{ required: batteryPresent, max: 20 }]}>
                          <Input placeholder="UN3480" maxLength={20} />
                        </Form.Item>
                      </Col>
                      <Col span={16}>
                        <Form.Item label={tr('Other Desc', '其他电池属性')} name={['battery', 'otherDesc']}>
                          <Input maxLength={255} />
                        </Form.Item>
                      </Col>
                      <Col span={24}>
                        <Form.Item label="MSDS URLs" name={['battery', 'msdsFileList']}>
                          <Input.TextArea rows={2} />
                        </Form.Item>
                      </Col>
                    </Row>
                  </>
                ),
              },
            ]}
          />
        </Form>
      </Modal>

      {/* Bulk Import Modal */}
      <Modal
        title={tr('Bulk Import Products (.xlsx)', '批量导入产品 (.xlsx)')}
        open={importModal.open}
        onCancel={() => setImportModal({ open: false })}
        footer={null}
      >
        <Form layout="vertical">
          {!hideCustomerField && (
            <Form.Item label={tr('Target Customer', '目标客户')} required>
              <Select
                placeholder={tr('Assign all imported SKUs to this customer', '导入时所有产品归属此客户')}
                value={importModal.customerId}
                onChange={(v) => setImportModal((s) => ({ ...s, customerId: v }))}
                showSearch
                optionFilterProp="children"
              >
                {customers.map((c) => (
                  <Option key={c.id} value={c.id}>
                    {c.name}
                  </Option>
                ))}
              </Select>
            </Form.Item>
          )}
          <Upload
            accept=".xlsx,.xls"
            showUploadList={false}
            beforeUpload={async (file) => {
              const effectiveCustomerId = importModal.customerId || (hideCustomerField ? defaultCustomerId : undefined);
              if (!effectiveCustomerId) {
                message.warning(tr('Please select a customer first', '请先选择客户'));
                return Upload.LIST_IGNORE;
              }
              const fd = new FormData();
              fd.append('file', file);
              fd.append('customerId', effectiveCustomerId);
              try {
                const res: any = await request.post('/products/bulk-import-excel', fd, {
                  headers: { 'Content-Type': 'multipart/form-data' },
                  timeout: 60000,
                });
                const { created, updated, errors } = res?.data || {};
                if (errors?.length) {
                  modal.warning({
                    title: tr(`Imported with ${errors.length} error(s)`, `导入完成（含 ${errors.length} 条错误）`),
                    content: (
                      <div>
                        <p>
                          {tr(`Created: ${created}, Updated: ${updated}`, `新增：${created}, 更新：${updated}`)}
                        </p>
                        <ul style={{ maxHeight: 240, overflow: 'auto', margin: 0, paddingLeft: 16 }}>
                          {errors.map((e: string, i: number) => (
                            <li key={i}>{e}</li>
                          ))}
                        </ul>
                      </div>
                    ),
                  });
                } else {
                  message.success(
                    tr(`Imported: ${created} created, ${updated} updated`, `导入成功：新增 ${created}, 更新 ${updated}`)
                  );
                }
                setImportModal({ open: false });
                void fetchProducts();
              } catch (err: any) {
                message.error(err?.response?.data?.message || tr('Import failed', '导入失败'));
              }
              return Upload.LIST_IGNORE;
            }}
          >
            <Button icon={<ImportOutlined />} type="primary">
              {tr('Select & Upload .xlsx File', '选择 .xlsx 文件并上传')}
            </Button>
          </Upload>
        </Form>
      </Modal>

      {/* Detail Drawer */}
      <Drawer
        title={`${tr('Product Details', '产品详情')} — ${detailDrawer?.sku}`}
        open={!!detailDrawer}
        onClose={() => setDetailDrawer(null)}
        width={720}
      >
        {detailDrawer && (
          <>
            <Descriptions title={tr('Basic Info', '基本信息')} column={2} size="small" bordered>
              <Descriptions.Item label="SKU">
                <code className="v4-mono">{detailDrawer.sku}</code>
              </Descriptions.Item>
              <Descriptions.Item label={tr('External SKU ID', 'SKU ID (外部标识)')}>
                <code className="v4-mono">{detailDrawer.externalSkuId || '-'}</code>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Barcode', '条形码')}>{detailDrawer.barcode || '-'}</Descriptions.Item>
              <Descriptions.Item label={tr('Chinese Name', '中文名')} span={2}>{detailDrawer.nameZh || '-'}</Descriptions.Item>
              <Descriptions.Item label={tr('English Name', '英文名')} span={2}>{detailDrawer.nameEn || '-'}</Descriptions.Item>
              <Descriptions.Item label={tr('Customer', '客户')}>{detailDrawer.customerName || '-'}</Descriptions.Item>
              <Descriptions.Item label="HS Code">{detailDrawer.hsCode || '-'}</Descriptions.Item>
              <Descriptions.Item label={tr('Origin', '原产国')}>{detailDrawer.originCountry || '-'}</Descriptions.Item>
              <Descriptions.Item label={tr('Unit', '单位')}>{detailDrawer.unit || '-'}</Descriptions.Item>
            </Descriptions>
            <Descriptions title={tr('Dimensions & Customs', '尺寸 / 申报')} column={2} size="small" bordered className="mt-4">
              <Descriptions.Item label={tr('Dimensions', '尺寸')}>
                {detailDrawer.length
                  ? `${detailDrawer.length}×${detailDrawer.width}×${detailDrawer.height} ${detailDrawer.dimensionUnit || ''}`
                  : '-'}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Weight', '重量')}>
                {detailDrawer.weight ? `${detailDrawer.weight} ${detailDrawer.weightUnit || ''}` : '-'}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Declared', '申报价值')}>
                {detailDrawer.declaredValue ? `${detailDrawer.declaredValue} ${detailDrawer.currency || ''}` : '-'}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Actual', '实际价值')}>{detailDrawer.actualValue ?? '-'}</Descriptions.Item>
              <Descriptions.Item label={tr('Material', '材质')}>{detailDrawer.material || '-'}</Descriptions.Item>
              <Descriptions.Item label={tr('Usage', '用途')}>{detailDrawer.usage || '-'}</Descriptions.Item>
            </Descriptions>
            <Descriptions title={tr('Compliance', '合规')} column={2} size="small" bordered className="mt-4">
              <Descriptions.Item label={tr('Battery', '电池配置')}>
                {detailDrawer.batteryConfig ? dictLabel('BATTERY_CONFIG', detailDrawer.batteryConfig) : '-'}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Hazmat', '危险品')}>
                {detailDrawer.isHazardous ? `${tr('Yes', '是')} (${detailDrawer.hazardCode || ''})` : tr('No', '否')}
              </Descriptions.Item>
              <Descriptions.Item label="Prop65">{detailDrawer.prop65 ? tr('Yes', '是') : tr('No', '否')}</Descriptions.Item>
              <Descriptions.Item label={tr('Food / Cold', '食品/冷藏')}>
                {[detailDrawer.isFood && tr('Food', '食品'), detailDrawer.isRefrigerated && tr('Cold', '冷藏')]
                  .filter(Boolean)
                  .join(' / ') || tr('No', '否')}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Serial', '序列号')}>
                {detailDrawer.hasSerialNumber ? tr('Yes', '是') : tr('No', '否')}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Lot', '批次管理')}>
                {detailDrawer.isLotControlled ? tr('Yes', '是') : tr('No', '否')}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Expiry Controlled', '效期管理')}>
                {detailDrawer.isExpiryControlled
                  ? `${tr('Yes', '是')}${detailDrawer.minShelfLifeDays ? ` (≥ ${detailDrawer.minShelfLifeDays}d)` : ''}`
                  : tr('No', '否')}
              </Descriptions.Item>
            </Descriptions>
            {detailDrawer.battery && (
              <Descriptions title={tr('Battery Details', '电池信息')} column={2} size="small" bordered className="mt-4">
                <Descriptions.Item label={tr('Type', '电池类型')}>{detailDrawer.battery.batteryType || '-'}</Descriptions.Item>
                <Descriptions.Item label={tr('Cell/Pack', '芯/组')}>{detailDrawer.battery.cellOrPack || '-'}</Descriptions.Item>
                <Descriptions.Item label={tr('Model', '型号')}>{detailDrawer.battery.batteryModel || '-'}</Descriptions.Item>
                <Descriptions.Item label={tr('Qty', '数量')}>{detailDrawer.battery.quantity ?? '-'}</Descriptions.Item>
                <Descriptions.Item label={tr('Weight(g)', '重量(g)')}>{detailDrawer.battery.weightGrams ?? '-'}</Descriptions.Item>
                <Descriptions.Item label="mAh">{detailDrawer.battery.capacityMah ?? '-'}</Descriptions.Item>
                <Descriptions.Item label="V">{detailDrawer.battery.voltageV ?? '-'}</Descriptions.Item>
                <Descriptions.Item label="UN">{detailDrawer.battery.unCode || '-'}</Descriptions.Item>
              </Descriptions>
            )}
            <div className="mt-5">
              <div className="text-[13px] font-semibold mb-2">
                {tr(`Serial Number Ledger (${productSerials.length})`, `产品序列号台账 (${productSerials.length})`)}
              </div>
              <Table
                rowKey="id"
                size="small"
                pagination={{ pageSize: 5 }}
                dataSource={productSerials}
                columns={[
                  { title: 'SN', dataIndex: 'serialNo', render: (v: string) => <span className="font-mono font-semibold">{v}</span> },
                  { title: tr('Status', '状态'), dataIndex: 'status', render: (v: string) => <Tag color={v === 'IN_STOCK' ? 'green' : v === 'SHIPPED' ? 'blue' : 'orange'}>{v}</Tag> },
                  { title: tr('Warehouse', '仓库'), render: (_: any, r: any) => r.warehouse?.code || '—' },
                  { title: tr('Outbound', '出库单'), render: (_: any, r: any) => r.outboundOrder?.orderNo || '—' },
                ]}
              />
            </div>
          </>
        )}
      </Drawer>

      <BarcodeBatchModal
        open={barcodeOpen}
        onClose={() => setBarcodeOpen(false)}
        targetType="SKU"
        ids={rows.map((r) => r.id)}
        scopeLabel={
          rows.length > 0
            ? tr(
                `Target: ${rows.length} product(s) on current page`,
                `打印范围：当前页 ${rows.length} 个商品 SKU（按条形码编号或 SKU 编码生成）`,
              )
            : tr('Target: up to 100 latest products', '打印范围：最新 100 个商品 SKU')
        }
      />
    </div>
  );
};

export default ProductManage;
