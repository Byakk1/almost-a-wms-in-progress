import React, { useRef, useState } from 'react';
import { PageContainer, ProTable } from '@ant-design/pro-components';
import type { ActionType, ProColumns } from '@ant-design/pro-components';
import {
  Button,
  Space,
  Steps,
  Card,
  Drawer,
  Descriptions,
  Table,
  Tag,
  Modal,
  Form,
  InputNumber,
  Input,
  Select,
  theme,
  Spin,
  Divider,
} from 'antd';
import {
  PlusOutlined, ExportOutlined, EyeOutlined, SwapOutlined,
  InboxOutlined, SendOutlined, DropboxOutlined,
} from '@ant-design/icons';
import request, { isStaleError } from '../../utils/request';
import { useCan } from '../../router/permissions';
import { message } from '../../utils/feedback';

type TransitStatus = 'PENDING' | 'RECEIVED' | 'SHIPPED';

interface TransitOrderRow {
  id: string;
  orderNo: string;
  customerName: string;
  totalItems: number;
  status: TransitStatus;
  trackingNo: string | null;
  createdAt: string;
}

// GET /transit-orders/:id — includes customer, items (each with product), and boxes.
interface TransitItem {
  id: string;
  productId: string;
  expectedQty: number;
  actualQty: number;
  product?: { sku: string; name: string } | null;
}
interface TransitBox {
  id: string;
  boxNo: string;
  pieces: number;
  actualWeight: number | null;
  chargeWeight: number | null;
  status: 'PENDING' | 'MEASURED' | 'SIGNED_OUT';
  trackingNo: string | null;
}
interface TransitDetail {
  id: string;
  orderNo: string;
  status: TransitStatus;
  trackingNo: string | null;
  createdAt: string;
  customer?: { name: string; customerCode?: string; code?: string } | null;
  items: TransitItem[];
  boxes?: TransitBox[];
}

type Option = { label: string; value: string };

const STATUS_STEPS: TransitStatus[] = ['PENDING', 'RECEIVED', 'SHIPPED'];
const STATUS_LABELS: Record<TransitStatus, string> = {
  PENDING: '待收货',
  RECEIVED: '已收货',
  SHIPPED: '已发出',
};
const BOX_STATUS_TAG: Record<TransitBox['status'], { color: string; text: string }> = {
  PENDING: { color: 'default', text: '待测量' },
  MEASURED: { color: 'processing', text: '已测量' },
  SIGNED_OUT: { color: 'success', text: '已签出' },
};

const TransitList: React.FC = () => {
  const actionRef = useRef<ActionType>(null);
  const { token } = theme.useToken();
  const canCreate = useCan(['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE']);
  const canCreateBox = useCan(['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR']);
  const canReceive = useCan('transit.receive'); // PUT /:id/receive — OPS only
  const canShip = useCan('transit.ship');       // PUT /:id/ship — OPS only

  const [detail, setDetail] = useState<TransitDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [receiveFor, setReceiveFor] = useState<TransitDetail | null>(null);
  const [shipFor, setShipFor] = useState<TransitOrderRow | TransitDetail | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [boxModalFor, setBoxModalFor] = useState<{ id: string; orderNo: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [customers, setCustomers] = useState<Option[]>([]);
  const [warehouses, setWarehouses] = useState<Option[]>([]);
  const [products, setProducts] = useState<Option[]>([]);
  const [carriers, setCarriers] = useState<string[]>([]);

  const [receiveForm] = Form.useForm();
  const [shipForm] = Form.useForm();
  const [createForm] = Form.useForm();
  const [boxForm] = Form.useForm();

  const fetchTransit = async (params: any) => {
    const { current, pageSize, ...rest } = params || {};
    const res: any = await request.get('/transit-orders', {
      params: { page: current, pageSize, ...rest },
    });
    return {
      data: res?.data ?? [],
      success: true,
      total: res?.pagination?.total ?? 0,
    };
  };

  const loadDetail = async (id: string): Promise<TransitDetail | null> => {
    setDetailLoading(true);
    try {
      const res: any = await request.get(`/transit-orders/${id}`);
      return res?.data ?? null;
    } catch {
      return null; // request.ts interceptor surfaces errors
    } finally {
      setDetailLoading(false);
    }
  };

  const openDetail = async (row: TransitOrderRow) => {
    setDetail({ id: row.id, orderNo: row.orderNo, status: row.status, trackingNo: row.trackingNo, createdAt: row.createdAt, items: [], boxes: [] });
    const d = await loadDetail(row.id);
    if (d) setDetail(d);
  };

  const openCreateModal = () => {
    setCreateOpen(true);
    setProducts([]);
    Promise.all([
      request.get('/customers', { params: { pageSize: 200 } }),
      request.get('/warehouses'),
    ])
      .then(([c, w]: any[]) => {
        setCustomers((c?.data ?? []).map((x: any) => ({
          value: x.id,
          label: `${x.name}${x.customerCode ? ` (${x.customerCode})` : ''}`,
        })));
        setWarehouses((w?.data ?? []).map((x: any) => ({
          value: x.id,
          label: `${x.code}${x.name ? ` · ${x.name}` : ''}`,
        })));
      })
      .catch(() => { /* request.ts interceptor surfaces errors */ });
  };

  const onCreateCustomerChange = async (customerId: string) => {
    createForm.setFieldsValue({ items: [{}] });
    setProducts([]);
    try {
      const res: any = await request.get('/products', { params: { customerId, pageSize: 500 } });
      setProducts((res?.data ?? []).map((x: any) => ({
        value: x.id,
        label: `${x.sku}${x.name ? ` · ${x.name}` : ''}`,
      })));
    } catch {
      // request.ts interceptor surfaces errors
    }
  };

  const submitCreate = async () => {
    let vals: any;
    try {
      vals = await createForm.validateFields();
    } catch {
      return;
    }
    setSubmitting(true);
    try {
      await request.post('/transit-orders', vals);
      message.success('中转单已创建');
      setCreateOpen(false);
      createForm.resetFields();
      actionRef.current?.reload();
    } catch {
      // interceptor surfaces error
    } finally {
      setSubmitting(false);
    }
  };

  const openBoxModal = (target: { id: string; orderNo: string }) => {
    setBoxModalFor(target);
    boxForm.setFieldsValue({ count: 1, pieces: 0, destination: undefined, courier: undefined });
    request.get('/outbound-orders/carriers')
      .then((res: any) => setCarriers(res?.data ?? []))
      .catch(() => { /* interceptor surfaces errors */ });
  };

  const submitCreateBox = async () => {
    let vals: any;
    try {
      vals = await boxForm.validateFields();
    } catch {
      return;
    }
    if (!boxModalFor) return;
    setSubmitting(true);
    try {
      const res: any = await request.post('/boxes', {
        transitOrderId: boxModalFor.id,
        count: vals.count,
        pieces: vals.pieces,
        destination: vals.destination?.trim() || undefined,
        courier: vals.courier || undefined,
      });
      const created: TransitBox[] = res?.data ?? [];
      message.success(`已创建 ${created.length} 个中转箱：${created.map((b) => b.boxNo).join(', ')}`);
      const targetId = boxModalFor.id;
      setBoxModalFor(null);
      boxForm.resetFields();
      if (detail?.id === targetId) {
        const refreshed = await loadDetail(targetId);
        if (refreshed) setDetail(refreshed);
      }
      actionRef.current?.reload();
    } catch {
      // interceptor surfaces errors
    } finally {
      setSubmitting(false);
    }
  };

  const openReceive = async (row: TransitOrderRow) => {
    const d = await loadDetail(row.id);
    if (!d) return;
    setReceiveFor(d);
    // Default each line to its outstanding quantity so the common case is one click.
    receiveForm.setFieldsValue({
      qty: Object.fromEntries(d.items.map((i) => [i.productId, Math.max(0, i.expectedQty - i.actualQty)])),
    });
  };

  const submitReceive = async () => {
    let vals: any;
    try {
      vals = await receiveForm.validateFields();
    } catch {
      return;
    }
    if (!receiveFor) return;
    const items = Object.entries(vals.qty ?? {})
      .map(([productId, qty]) => ({ productId, qty: Number(qty) }))
      .filter((i) => i.qty > 0);
    if (!items.length) {
      message.warning('请至少填写一项收货数量');
      return;
    }
    setSubmitting(true);
    try {
      await request.put(`/transit-orders/${receiveFor.id}/receive`, { items });
      message.success(`${receiveFor.orderNo} 已收货`);
      setReceiveFor(null);
      receiveForm.resetFields();
      actionRef.current?.reload();
    } catch (err) {
      if (isStaleError(err)) {
        setReceiveFor(null);
        receiveForm.resetFields();
        actionRef.current?.reload();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const submitShip = async () => {
    let vals: any;
    try {
      vals = await shipForm.validateFields();
    } catch {
      return;
    }
    if (!shipFor) return;
    setSubmitting(true);
    try {
      await request.put(`/transit-orders/${shipFor.id}/ship`, { trackingNo: vals.trackingNo });
      message.success(`${shipFor.orderNo} 已发出，物流单号 ${vals.trackingNo}`);
      setShipFor(null);
      shipForm.resetFields();
      actionRef.current?.reload();
    } catch (err) {
      if (isStaleError(err)) {
        setShipFor(null);
        shipForm.resetFields();
        actionRef.current?.reload();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const columns: ProColumns<TransitOrderRow>[] = [
    {
      title: '中转单号',
      dataIndex: 'orderNo',
      copyable: true,
      width: 180,
      render: (v) => <span className="font-mono text-sm">{v as string}</span>,
    },
    { title: '客户名称', dataIndex: 'customerName', ellipsis: true },
    {
      title: 'SKU件数',
      dataIndex: 'totalItems',
      width: 100,
      search: false,
    },
    {
      title: '物流单号',
      dataIndex: 'trackingNo',
      width: 160,
      render: (v) => (v ? <span className="font-mono text-sm">{v as string}</span> : <span className="text-text-muted">—</span>),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      valueEnum: {
        PENDING:  { text: '待收货', status: 'Default' },
        RECEIVED: { text: '已收货', status: 'Processing' },
        SHIPPED:  { text: '已发出', status: 'Success' },
      },
    },
    {
      title: '创建时间',
      dataIndex: 'createdAt',
      valueType: 'dateTime',
      width: 160,
      search: false,
    },
    {
      title: '操作',
      valueType: 'option',
      width: 240,
      render: (_, record) => [
        <a key="view" onClick={() => openDetail(record)}>
          <EyeOutlined className="mr-1" />详情
        </a>,
        // The backend only allows PENDING→RECEIVED→SHIPPED, so each action is
        // offered on exactly the status that accepts it.
        record.status === 'PENDING' && canReceive && (
          <a key="receive" onClick={() => openReceive(record)}>
            <InboxOutlined className="mr-1" />收货
          </a>
        ),
        record.status !== 'SHIPPED' && canCreateBox && (
          <a key="box" onClick={() => openBoxModal({ id: record.id, orderNo: record.orderNo })}>
            <DropboxOutlined className="mr-1" />建箱
          </a>
        ),
        record.status === 'RECEIVED' && canShip && (
          <a key="ship" onClick={() => { setShipFor(record); shipForm.resetFields(); }}>
            <SendOutlined className="mr-1" />发货
          </a>
        ),
      ],
    },
  ];

  const itemColumns = [
    { title: 'SKU', dataIndex: ['product', 'sku'], render: (_: any, r: TransitItem) => r.product?.sku ?? '—' },
    { title: '商品名称', dataIndex: ['product', 'name'], ellipsis: true, render: (_: any, r: TransitItem) => r.product?.name ?? '—' },
    { title: '预期数量', dataIndex: 'expectedQty', width: 100 },
    {
      title: '实收数量', dataIndex: 'actualQty', width: 100,
      render: (v: number, r: TransitItem) => (
        <span style={{ color: v >= r.expectedQty ? token.colorSuccess : token.colorWarning }}>{v}</span>
      ),
    },
  ];

  const boxColumns = [
    { title: '箱号', dataIndex: 'boxNo', width: 160, render: (v: string) => <code className="code">{v}</code> },
    { title: '件数', dataIndex: 'pieces', width: 70 },
    { title: '实重(kg)', dataIndex: 'actualWeight', width: 90, render: (v: number | null) => v ?? '—' },
    { title: '计费重(kg)', dataIndex: 'chargeWeight', width: 100, render: (v: number | null) => v ?? '—' },
    {
      title: '状态', dataIndex: 'status', width: 90,
      render: (v: TransitBox['status']) => <Tag color={BOX_STATUS_TAG[v]?.color}>{BOX_STATUS_TAG[v]?.text ?? v}</Tag>,
    },
    { title: '物流单号', dataIndex: 'trackingNo', render: (v: string | null) => v || '—' },
  ];

  return (
    <PageContainer
      header={{
        title: '中转管理',
        subTitle: '管理中转单据：到货 → 收货 → 建箱 → 出库发运',
      }}
    >
      <Card size="small" className="mb-4 shadow-sm">
        <Steps
          size="small"
          current={STATUS_STEPS.length - 1}
          items={STATUS_STEPS.map((s) => ({ title: STATUS_LABELS[s] }))}
        />
      </Card>

      <ProTable<TransitOrderRow>
        columns={columns}
        actionRef={actionRef}
        cardBordered
        request={fetchTransit}
        rowKey="id"
        scroll={{ x: 1160 }}
        search={{ labelWidth: 'auto', collapsed: false }}
        pagination={{ pageSize: 10, showSizeChanger: true }}
        dateFormatter="string"
        headerTitle={<Space><SwapOutlined style={{ color: token.colorPrimary }} /><span>中转单列表</span></Space>}
        toolBarRender={() => [
          <Button key="export" icon={<ExportOutlined />} disabled>导出</Button>,
          canCreate && (
            <Button key="add" type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>
              新建中转单
            </Button>
          ),
        ]}
      />

      <Drawer
        title={detail ? `中转单 ${detail.orderNo}` : '中转单详情'}
        width={760}
        open={!!detail}
        onClose={() => setDetail(null)}
        extra={detail && detail.status !== 'SHIPPED' && canCreateBox && (
          <Button type="primary" icon={<DropboxOutlined />} onClick={() => openBoxModal({ id: detail.id, orderNo: detail.orderNo })}>
            新建中转箱
          </Button>
        )}
        destroyOnHidden
      >
        <Spin spinning={detailLoading}>
          {detail && (
            <>
              <Descriptions column={2} size="small" bordered className="mb-4">
                <Descriptions.Item label="中转单号" span={2}>{detail.orderNo}</Descriptions.Item>
                <Descriptions.Item label="客户">
                  {detail.customer?.name ?? '—'}
                </Descriptions.Item>
                <Descriptions.Item label="状态">
                  <Tag color={detail.status === 'SHIPPED' ? 'success' : detail.status === 'RECEIVED' ? 'processing' : 'default'}>
                    {STATUS_LABELS[detail.status]}
                  </Tag>
                </Descriptions.Item>
                <Descriptions.Item label="物流单号" span={2}>
                  {detail.trackingNo || '—'}
                </Descriptions.Item>
              </Descriptions>
              <Table
                size="small"
                rowKey="id"
                dataSource={detail.items}
                columns={itemColumns as any}
                pagination={false}
                locale={{ emptyText: '无明细' }}
              />
              <Divider orientation="left" className="mt-6">关联中转箱（{detail.boxes?.length ?? 0}）</Divider>
              <Table
                size="small"
                rowKey="id"
                dataSource={detail.boxes ?? []}
                columns={boxColumns as any}
                pagination={false}
                locale={{ emptyText: '尚未建箱，可点击右上角「新建中转箱」' }}
              />
            </>
          )}
        </Spin>
      </Drawer>

      <Modal
        title="新建中转单"
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={submitCreate}
        confirmLoading={submitting}
        width={720}
        destroyOnHidden
      >
        <Form form={createForm} layout="vertical" preserve={false} initialValues={{ items: [{}] }}>
          <Form.Item name="customerId" label="客户" rules={[{ required: true, message: '请选择客户' }]}>
            <Select showSearch optionFilterProp="label" options={customers} placeholder="选择客户" onChange={onCreateCustomerChange} />
          </Form.Item>
          <Form.Item name="warehouseId" label="海外仓" rules={[{ required: true, message: '请选择仓库' }]}>
            <Select showSearch optionFilterProp="label" options={warehouses} placeholder="选择仓库" />
          </Form.Item>
          <Form.Item name="trackingNo" label="头程物流单号（选填）">
            <Input placeholder="例如 1Z999AA10123456784" />
          </Form.Item>
          <div className="font-medium mb-2">商品明细</div>
          <Form.List name="items">
            {(fields, { add, remove }) => (
              <div className="flex flex-col gap-2 mb-2">
                {fields.map(({ key, name }) => (
                  <Space key={key} align="baseline">
                    <Form.Item name={[name, 'productId']} rules={[{ required: true, message: '选择商品' }]} className="mb-0">
                      <Select showSearch optionFilterProp="label" options={products} placeholder="先选客户，再选商品" style={{ width: 380 }} />
                    </Form.Item>
                    <Form.Item name={[name, 'expectedQty']} rules={[{ required: true, message: '预期数量' }]} className="mb-0">
                      <InputNumber min={1} precision={0} placeholder="预期数量" />
                    </Form.Item>
                    {fields.length > 1 && <a className="text-red-500" onClick={() => remove(name)}>删除</a>}
                  </Space>
                ))}
                <a onClick={() => add()}>+ 添加明细行</a>
              </div>
            )}
          </Form.List>
        </Form>
      </Modal>

      <Modal
        title={boxModalFor ? `新建中转箱 · ${boxModalFor.orderNo}` : '新建中转箱'}
        open={!!boxModalFor}
        onCancel={() => setBoxModalFor(null)}
        onOk={submitCreateBox}
        confirmLoading={submitting}
        okText="确认建箱"
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={boxForm} layout="vertical">
          <Form.Item label="建箱数量" name="count" rules={[{ required: true, message: '请填写建箱数量' }]}>
            <InputNumber min={1} max={100} precision={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item label="每箱件数（选填）" name="pieces">
            <InputNumber min={0} precision={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item label="目的地（选填）" name="destination">
            <Input placeholder="例如 CA/ON 或 US" />
          </Form.Item>
          <Form.Item label="承运商（选填）" name="courier">
            <Select allowClear showSearch placeholder="选择承运商">
              {carriers.map((c) => <Select.Option key={c} value={c}>{c}</Select.Option>)}
            </Select>
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={receiveFor ? `收货 · ${receiveFor.orderNo}` : '收货'}
        open={!!receiveFor}
        onCancel={() => setReceiveFor(null)}
        onOk={submitReceive}
        confirmLoading={submitting}
        okText="确认收货"
        cancelText="取消"
        destroyOnHidden
        width={620}
      >
        {receiveFor && (
          <Form form={receiveForm} layout="vertical">
            <div className="mb-3 text-sm text-wms-ink-secondary">
              录入本次实收数量，提交后单据将变为「已收货」。
            </div>
            {receiveFor.items.map((it) => (
              <Form.Item
                key={it.productId}
                label={`${it.product?.sku ?? it.productId}${it.product?.name ? ` · ${it.product.name}` : ''}（预期 ${it.expectedQty} / 已收 ${it.actualQty}）`}
                name={['qty', it.productId]}
                rules={[{ type: 'integer', min: 0, message: '收货数量须为非负整数' }]}
              >
                <InputNumber style={{ width: '100%' }} min={0} max={Math.max(0, it.expectedQty - it.actualQty)} precision={0} />
              </Form.Item>
            ))}
          </Form>
        )}
      </Modal>

      <Modal
        title={shipFor ? `发货 · ${shipFor.orderNo}` : '发货'}
        open={!!shipFor}
        onCancel={() => setShipFor(null)}
        onOk={submitShip}
        confirmLoading={submitting}
        okText="确认发货"
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={shipForm} layout="vertical">
          <Form.Item
            label="物流单号"
            name="trackingNo"
            rules={[{ required: true, message: '请输入物流单号' }]}
          >
            <Input placeholder="例如 SF1234567890" />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
};

export default TransitList;
