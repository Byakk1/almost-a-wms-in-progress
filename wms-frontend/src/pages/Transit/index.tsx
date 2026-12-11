import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
  Steps,
} from 'antd';
import {
  CopyOutlined,
  DropboxOutlined,
  EyeOutlined,
  InboxOutlined,
  SendOutlined,
} from '@ant-design/icons';
import request, { isStaleError } from '../../utils/request';
import TransitDispatchDrawer from './TransitDispatchDrawer';
import { useCan } from '../../router/permissions';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import {
  IconPlus,
  V4Card,
  V4DataTable,
  V4FilterBar,
  V4PageHeader,
  V4Segmented,
  V4StatusPill,
  type V4Column,
  type V4Tone,
} from '../../components/v4';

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

const STATUS_TONE: Record<TransitStatus, V4Tone> = {
  PENDING: 'neutral',
  RECEIVED: 'primary',
  SHIPPED: 'green',
};

const BOX_STATUS_TONE: Record<TransitBox['status'], V4Tone> = {
  PENDING: 'neutral',
  MEASURED: 'primary',
  SIGNED_OUT: 'green',
};

const fmtDate = (v?: string | null) => (v ? v.replace('T', ' ').slice(0, 19) : '—');

const TransitList: React.FC = () => {
  const { tr } = useI18n();
  const canCreate = useCan(['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE']);
  const canCreateBox = useCan(['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR']);
  const canReceive = useCan('transit.receive'); // PUT /:id/receive — OPS only
  const canShip = useCan('transit.ship'); // PUT /:id/ship — OPS only

  const [rows, setRows] = useState<TransitOrderRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [dispatchDrawerOpen, setDispatchDrawerOpen] = useState(false);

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

  const statusLabel = useCallback(
    (s: TransitStatus) => {
      if (s === 'PENDING') return tr('Pending Receipt', '待收货');
      if (s === 'RECEIVED') return tr('Received', '已收货');
      return tr('Shipped', '已发出');
    },
    [tr]
  );

  const boxStatusLabel = useCallback(
    (s: TransitBox['status']) => {
      if (s === 'PENDING') return tr('Pending Measure', '待测量');
      if (s === 'MEASURED') return tr('Measured', '已测量');
      return tr('Signed Out', '已签出');
    },
    [tr]
  );

  const copyText = (text: string) => {
    navigator.clipboard?.writeText(text);
    message.success(tr(`Copied ${text}`, `已复制 ${text}`));
  };

  const fetchTransit = useCallback(
    async (p = page, ps = pageSize, st = statusFilter, kw = appliedKeyword) => {
      setLoading(true);
      try {
        const res: any = await request.get('/transit-orders', {
          params: {
            page: p,
            pageSize: ps,
            status: st !== 'ALL' ? st : undefined,
            orderNo: kw.trim() || undefined,
          },
        });
        const list: TransitOrderRow[] = Array.isArray(res?.data) ? res.data : [];
        setRows(list);
        setTotal(res?.pagination?.total ?? list.length);
      } catch {
        // request.ts interceptor surfaces errors
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, statusFilter, appliedKeyword]
  );

  useEffect(() => {
    void fetchTransit(page, pageSize, statusFilter, appliedKeyword);
  }, [fetchTransit, page, pageSize, statusFilter, appliedKeyword]);

  const filteredRows = useMemo(() => {
    const q = appliedKeyword.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.orderNo.toLowerCase().includes(q) ||
        (r.customerName ?? '').toLowerCase().includes(q) ||
        (r.trackingNo ?? '').toLowerCase().includes(q)
    );
  }, [rows, appliedKeyword]);

  const reload = () => {
    void fetchTransit(page, pageSize, statusFilter, appliedKeyword);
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
    setDetail({
      id: row.id,
      orderNo: row.orderNo,
      status: row.status,
      trackingNo: row.trackingNo,
      createdAt: row.createdAt,
      items: [],
      boxes: [],
    });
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
        setCustomers(
          (c?.data ?? []).map((x: any) => ({
            value: x.id,
            label: `${x.name}${x.customerCode ? ` (${x.customerCode})` : ''}`,
          }))
        );
        setWarehouses(
          (w?.data ?? []).map((x: any) => ({
            value: x.id,
            label: `${x.code}${x.name ? ` · ${x.name}` : ''}`,
          }))
        );
      })
      .catch(() => {
        /* request.ts interceptor surfaces errors */
      });
  };

  const onCreateCustomerChange = async (customerId: string) => {
    createForm.setFieldsValue({ items: [{}] });
    setProducts([]);
    try {
      const res: any = await request.get('/products', { params: { customerId, pageSize: 500 } });
      setProducts(
        (res?.data ?? []).map((x: any) => ({
          value: x.id,
          label: `${x.sku}${x.name ? ` · ${x.name}` : ''}`,
        }))
      );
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
      message.success(tr('Transit order created', '中转单已创建'));
      setCreateOpen(false);
      createForm.resetFields();
      reload();
    } catch {
      // interceptor surfaces error
    } finally {
      setSubmitting(false);
    }
  };

  const openBoxModal = (target: { id: string; orderNo: string }) => {
    setBoxModalFor(target);
    boxForm.setFieldsValue({ count: 1, pieces: 0, destination: undefined, courier: undefined });
    request
      .get('/outbound-orders/carriers')
      .then((res: any) => setCarriers(res?.data ?? []))
      .catch(() => {
        /* interceptor surfaces errors */
      });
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
      message.success(
        tr(
          `Created ${created.length} transit box(es): ${created.map((b) => b.boxNo).join(', ')}`,
          `已创建 ${created.length} 个中转箱：${created.map((b) => b.boxNo).join(', ')}`
        )
      );
      const targetId = boxModalFor.id;
      setBoxModalFor(null);
      boxForm.resetFields();
      if (detail?.id === targetId) {
        const refreshed = await loadDetail(targetId);
        if (refreshed) setDetail(refreshed);
      }
      reload();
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
      qty: Object.fromEntries(
        d.items.map((i) => [i.productId, Math.max(0, i.expectedQty - i.actualQty)])
      ),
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
      message.warning(tr('Enter at least one received quantity', '请至少填写一项收货数量'));
      return;
    }
    setSubmitting(true);
    try {
      await request.put(`/transit-orders/${receiveFor.id}/receive`, { items });
      message.success(tr(`${receiveFor.orderNo} received`, `${receiveFor.orderNo} 已收货`));
      setReceiveFor(null);
      receiveForm.resetFields();
      reload();
    } catch (err) {
      if (isStaleError(err)) {
        setReceiveFor(null);
        receiveForm.resetFields();
        reload();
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
      message.success(
        tr(
          `${shipFor.orderNo} shipped, tracking # ${vals.trackingNo}`,
          `${shipFor.orderNo} 已发出，物流单号 ${vals.trackingNo}`
        )
      );
      setShipFor(null);
      shipForm.resetFields();
      reload();
    } catch (err) {
      if (isStaleError(err)) {
        setShipFor(null);
        shipForm.resetFields();
        reload();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const columns: V4Column<TransitOrderRow>[] = [
    {
      key: 'orderNo',
      title: tr('Transit Order #', '中转单号'),
      dataIndex: 'orderNo',
      sortable: true,
      render: (r) => (
        <span className="inline-flex items-center gap-1.5 v4-mono text-[12.5px] font-semibold text-v4-ink">
          <span>{r.orderNo}</span>
          <button
            type="button"
            aria-label={tr('Copy order number', '复制单号')}
            onClick={(e) => {
              e.stopPropagation();
              copyText(r.orderNo);
            }}
            className="border-0 bg-transparent p-0.5 text-v4-muted hover:text-v4-primary cursor-pointer"
          >
            <CopyOutlined className="text-[11px]" />
          </button>
        </span>
      ),
    },
    {
      key: 'customerName',
      title: tr('Customer', '客户名称'),
      dataIndex: 'customerName',
      sortable: true,
      render: (r) => <span className="font-medium text-v4-ink">{r.customerName || '—'}</span>,
    },
    {
      key: 'totalItems',
      title: tr('SKU Qty', 'SKU件数'),
      dataIndex: 'totalItems',
      align: 'right',
      mono: true,
      sortable: true,
    },
    {
      key: 'trackingNo',
      title: tr('Tracking #', '物流单号'),
      dataIndex: 'trackingNo',
      render: (r) =>
        r.trackingNo ? (
          <span className="v4-mono text-[12.5px] text-v4-ink">{r.trackingNo}</span>
        ) : (
          <span className="text-v4-muted">—</span>
        ),
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      dataIndex: 'status',
      render: (r) => <V4StatusPill label={statusLabel(r.status)} tone={STATUS_TONE[r.status]} />,
    },
    {
      key: 'createdAt',
      title: tr('Created At', '创建时间'),
      dataIndex: 'createdAt',
      mono: true,
      sortable: true,
      render: (r) => <span className="v4-mono text-[12px] text-v4-muted">{fmtDate(r.createdAt)}</span>,
    },
    {
      key: 'actions',
      title: tr('Actions', '操作'),
      align: 'right',
      render: (record) => (
        <div
          className="inline-flex flex-wrap items-center justify-end gap-2.5"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => void openDetail(record)}
            className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-primary hover:underline cursor-pointer"
          >
            <EyeOutlined />
            <span>{tr('Details', '详情')}</span>
          </button>
          {/* The backend only allows PENDING→RECEIVED→SHIPPED, so each action is offered on the matching status. */}
          {record.status === 'PENDING' && canReceive && (
            <button
              type="button"
              onClick={() => void openReceive(record)}
              className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-primary hover:underline cursor-pointer"
            >
              <InboxOutlined />
              <span>{tr('Receive', '收货')}</span>
            </button>
          )}
          {record.status !== 'SHIPPED' && canCreateBox && (
            <button
              type="button"
              onClick={() => openBoxModal({ id: record.id, orderNo: record.orderNo })}
              className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-primary hover:underline cursor-pointer"
            >
              <DropboxOutlined />
              <span>{tr('Create Box', '建箱')}</span>
            </button>
          )}
          {record.status === 'RECEIVED' && canShip && (
            <button
              type="button"
              onClick={() => {
                setShipFor(record);
                shipForm.resetFields();
              }}
              className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-green hover:underline cursor-pointer"
            >
              <SendOutlined />
              <span>{tr('Ship', '发货')}</span>
            </button>
          )}
        </div>
      ),
    },
  ];

  const itemColumns: V4Column<TransitItem>[] = [
    {
      key: 'sku',
      title: 'SKU',
      mono: true,
      render: (r) => r.product?.sku ?? '—',
    },
    {
      key: 'name',
      title: tr('Product Name', '商品名称'),
      render: (r) => r.product?.name ?? '—',
    },
    {
      key: 'expectedQty',
      title: tr('Expected Qty', '预期数量'),
      dataIndex: 'expectedQty',
      align: 'right',
      mono: true,
    },
    {
      key: 'actualQty',
      title: tr('Actual Qty', '实收数量'),
      dataIndex: 'actualQty',
      align: 'right',
      mono: true,
      render: (r) => (
        <span
          className="font-semibold"
          style={{
            color: r.actualQty >= r.expectedQty ? 'var(--status-green)' : 'var(--status-amber)',
          }}
        >
          {r.actualQty}
        </span>
      ),
    },
  ];

  const boxColumns: V4Column<TransitBox>[] = [
    {
      key: 'boxNo',
      title: tr('Box #', '箱号'),
      dataIndex: 'boxNo',
      render: (r) => (
        <code className="v4-mono text-[12px] bg-v4-elevated border border-v4-border text-v4-ink px-2 py-0.5 rounded-full">
          {r.boxNo}
        </code>
      ),
    },
    {
      key: 'pieces',
      title: tr('Pieces', '件数'),
      dataIndex: 'pieces',
      align: 'right',
      mono: true,
    },
    {
      key: 'actualWeight',
      title: tr('Actual Wt (kg)', '实重(kg)'),
      align: 'right',
      mono: true,
      render: (r) => r.actualWeight ?? '—',
    },
    {
      key: 'chargeWeight',
      title: tr('Charge Wt (kg)', '计费重(kg)'),
      align: 'right',
      mono: true,
      render: (r) => r.chargeWeight ?? '—',
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      render: (r) => (
        <V4StatusPill label={boxStatusLabel(r.status)} tone={BOX_STATUS_TONE[r.status] ?? 'neutral'} />
      ),
    },
    {
      key: 'trackingNo',
      title: tr('Tracking #', '物流单号'),
      mono: true,
      render: (r) => r.trackingNo || '—',
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Transit Management', '中转管理')}
        subtitle={tr(
          'Manage transit orders: Arrival → Receive → Create Boxes → Dispatch',
          '管理中转单据：到货 → 收货 → 建箱 → 出库发运'
        )}
        extra={
          <>
            <button type="button" onClick={() => setDispatchDrawerOpen(true)} className="v4-btn-ghost">
              <SendOutlined />
              <span>{tr('Dispatch Manifests', '中转出货单')}</span>
            </button>
            {canCreate && (
              <button type="button" onClick={openCreateModal} className="v4-btn-primary">
                <IconPlus />
                <span>{tr('New Transit Order', '新建中转单')}</span>
              </button>
            )}
          </>
        }
      />

      <V4Card>
        <Steps
          size="small"
          current={STATUS_STEPS.length - 1}
          items={STATUS_STEPS.map((s) => ({ title: statusLabel(s) }))}
        />
      </V4Card>

      <V4Card
        title={tr('Transit Orders', '中转单列表')}
        extra={
          <V4Segmented
            value={statusFilter}
            onChange={(val) => {
              setPage(1);
              setStatusFilter(val);
            }}
            options={[
              { value: 'ALL', label: tr('All', '全部') },
              { value: 'PENDING', label: tr('Pending', '待收货') },
              { value: 'RECEIVED', label: tr('Received', '已收货') },
              { value: 'SHIPPED', label: tr('Shipped', '已发出') },
            ]}
          />
        }
      >
        <V4DataTable
          columns={columns}
          dataSource={filteredRows}
          rowKey="id"
          loading={loading}
          onRowClick={(r) => void openDetail(r)}
          emptyText={tr('No transit orders found', '暂无中转单数据')}
          toolbar={
            <V4FilterBar
              searchValue={keyword}
              onSearchChange={setKeyword}
              onSearchSubmit={() => {
                setPage(1);
                setAppliedKeyword(keyword);
              }}
              searchPlaceholder={tr(
                'Search transit order #, customer, tracking #...',
                '搜索中转单号、客户名称、物流单号…'
              )}
              onReset={() => {
                setKeyword('');
                setAppliedKeyword('');
                setStatusFilter('ALL');
                setPage(1);
              }}
              onRefresh={reload}
              loading={loading}
            />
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

      <Drawer
        title={detail ? tr(`Transit Order ${detail.orderNo}`, `中转单 ${detail.orderNo}`) : tr('Transit Order Details', '中转单详情')}
        width={760}
        open={!!detail}
        onClose={() => setDetail(null)}
        extra={
          detail &&
          detail.status !== 'SHIPPED' &&
          canCreateBox && (
            <button
              type="button"
              onClick={() => openBoxModal({ id: detail.id, orderNo: detail.orderNo })}
              className="v4-btn-primary h-9 px-4 text-[12.5px]"
            >
              <DropboxOutlined />
              <span>{tr('Create Transit Box', '新建中转箱')}</span>
            </button>
          )
        }
        destroyOnHidden
      >
        <Spin spinning={detailLoading}>
          {detail && (
            <div className="space-y-5">
              <Descriptions column={2} size="small" bordered>
                <Descriptions.Item label={tr('Transit Order #', '中转单号')} span={2}>
                  <span className="v4-mono font-semibold">{detail.orderNo}</span>
                </Descriptions.Item>
                <Descriptions.Item label={tr('Customer', '客户')}>
                  {detail.customer?.name ?? '—'}
                </Descriptions.Item>
                <Descriptions.Item label={tr('Status', '状态')}>
                  <V4StatusPill label={statusLabel(detail.status)} tone={STATUS_TONE[detail.status]} />
                </Descriptions.Item>
                <Descriptions.Item label={tr('Tracking #', '物流单号')} span={2}>
                  <span className="v4-mono">{detail.trackingNo || '—'}</span>
                </Descriptions.Item>
              </Descriptions>

              <div>
                <h3 className="m-0 mb-2.5 text-[14px] font-semibold text-v4-heading">
                  {tr('Line Items', '商品明细')} ({detail.items.length})
                </h3>
                <V4DataTable
                  rowKey="id"
                  dataSource={detail.items}
                  columns={itemColumns}
                  emptyText={tr('No items', '无明细')}
                />
              </div>

              <div>
                <h3 className="m-0 mb-2.5 text-[14px] font-semibold text-v4-heading">
                  {tr('Associated Transit Boxes', '关联中转箱')} ({detail.boxes?.length ?? 0})
                </h3>
                <V4DataTable
                  rowKey="id"
                  dataSource={detail.boxes ?? []}
                  columns={boxColumns}
                  emptyText={tr(
                    'No boxes yet — click "Create Transit Box" in the top right',
                    '尚未建箱，可点击右上角「新建中转箱」'
                  )}
                />
              </div>
            </div>
          )}
        </Spin>
      </Drawer>

      <Modal
        title={tr('New Transit Order', '新建中转单')}
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={submitCreate}
        okText={tr('Create', '确认创建')}
        cancelText={tr('Cancel', '取消')}
        confirmLoading={submitting}
        width={720}
        destroyOnHidden
      >
        <Form form={createForm} layout="vertical" preserve={false} initialValues={{ items: [{}] }}>
          <Form.Item
            name="customerId"
            label={tr('Customer', '客户')}
            rules={[{ required: true, message: tr('Please select a customer', '请选择客户') }]}
          >
            <Select
              showSearch
              optionFilterProp="label"
              options={customers}
              placeholder={tr('Select customer', '选择客户')}
              onChange={onCreateCustomerChange}
            />
          </Form.Item>
          <Form.Item
            name="warehouseId"
            label={tr('Warehouse', '海外仓')}
            rules={[{ required: true, message: tr('Please select a warehouse', '请选择仓库') }]}
          >
            <Select
              showSearch
              optionFilterProp="label"
              options={warehouses}
              placeholder={tr('Select warehouse', '选择仓库')}
            />
          </Form.Item>
          <Form.Item name="trackingNo" label={tr('First-Mile Tracking # (Optional)', '头程物流单号（选填）')}>
            <Input placeholder={tr('e.g. 1Z999AA10123456784', '例如 1Z999AA10123456784')} />
          </Form.Item>
          <div className="font-semibold text-[13px] text-v4-heading mb-2">
            {tr('Product Line Items', '商品明细')}
          </div>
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
                        placeholder={tr('Select customer first, then SKU', '先选客户，再选商品')}
                        style={{ width: 380 }}
                      />
                    </Form.Item>
                    <Form.Item
                      name={[name, 'expectedQty']}
                      rules={[{ required: true, message: tr('Expected qty', '预期数量') }]}
                      className="mb-0"
                    >
                      <InputNumber min={1} precision={0} placeholder={tr('Expected qty', '预期数量')} />
                    </Form.Item>
                    {fields.length > 1 && (
                      <button
                        type="button"
                        onClick={() => remove(name)}
                        className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-red hover:underline cursor-pointer"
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
        </Form>
      </Modal>

      <Modal
        title={
          boxModalFor
            ? tr(`Create Transit Box · ${boxModalFor.orderNo}`, `新建中转箱 · ${boxModalFor.orderNo}`)
            : tr('Create Transit Box', '新建中转箱')
        }
        open={!!boxModalFor}
        onCancel={() => setBoxModalFor(null)}
        onOk={submitCreateBox}
        confirmLoading={submitting}
        okText={tr('Confirm', '确认建箱')}
        cancelText={tr('Cancel', '取消')}
        destroyOnHidden
      >
        <Form form={boxForm} layout="vertical">
          <Form.Item
            label={tr('Box Count', '建箱数量')}
            name="count"
            rules={[{ required: true, message: tr('Enter box count', '请填写建箱数量') }]}
          >
            <InputNumber min={1} max={100} precision={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item label={tr('Pieces per Box (Optional)', '每箱件数（选填）')} name="pieces">
            <InputNumber min={0} precision={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item label={tr('Destination (Optional)', '目的地（选填）')} name="destination">
            <Input placeholder={tr('e.g. CA/ON or US', '例如 CA/ON 或 US')} />
          </Form.Item>
          <Form.Item label={tr('Carrier (Optional)', '承运商（选填）')} name="courier">
            <Select allowClear showSearch placeholder={tr('Select carrier', '选择承运商')}>
              {carriers.map((c) => (
                <Select.Option key={c} value={c}>
                  {c}
                </Select.Option>
              ))}
            </Select>
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={receiveFor ? tr(`Receive · ${receiveFor.orderNo}`, `收货 · ${receiveFor.orderNo}`) : tr('Receive', '收货')}
        open={!!receiveFor}
        onCancel={() => setReceiveFor(null)}
        onOk={submitReceive}
        confirmLoading={submitting}
        okText={tr('Confirm Receipt', '确认收货')}
        cancelText={tr('Cancel', '取消')}
        destroyOnHidden
        width={620}
      >
        {receiveFor && (
          <Form form={receiveForm} layout="vertical">
            <div className="mb-3 text-[13px] text-v4-muted">
              {tr(
                'Enter actual quantities received. Order status will advance to Received upon submission.',
                '录入本次实收数量，提交后单据将变为「已收货」。'
              )}
            </div>
            {receiveFor.items.map((it) => (
              <Form.Item
                key={it.productId}
                label={`${it.product?.sku ?? it.productId}${it.product?.name ? ` · ${it.product.name}` : ''} (${tr(`Expected ${it.expectedQty} / Received ${it.actualQty}`, `预期 ${it.expectedQty} / 已收 ${it.actualQty}`)})`}
                name={['qty', it.productId]}
                rules={[
                  {
                    type: 'integer',
                    min: 0,
                    message: tr('Quantity must be a non-negative integer', '收货数量须为非负整数'),
                  },
                ]}
              >
                <InputNumber
                  style={{ width: '100%' }}
                  min={0}
                  max={Math.max(0, it.expectedQty - it.actualQty)}
                  precision={0}
                />
              </Form.Item>
            ))}
          </Form>
        )}
      </Modal>

      <Modal
        title={shipFor ? tr(`Ship · ${shipFor.orderNo}`, `发货 · ${shipFor.orderNo}`) : tr('Ship', '发货')}
        open={!!shipFor}
        onCancel={() => setShipFor(null)}
        onOk={submitShip}
        confirmLoading={submitting}
        okText={tr('Confirm Shipment', '确认发货')}
        cancelText={tr('Cancel', '取消')}
        destroyOnHidden
      >
        <Form form={shipForm} layout="vertical">
          <Form.Item
            label={tr('Tracking #', '物流单号')}
            name="trackingNo"
            rules={[{ required: true, message: tr('Please enter tracking number', '请输入物流单号') }]}
          >
            <Input placeholder={tr('e.g. SF1234567890', '例如 SF1234567890')} />
          </Form.Item>
        </Form>
      </Modal>

      <TransitDispatchDrawer
        open={dispatchDrawerOpen}
        onClose={() => setDispatchDrawerOpen(false)}
      />
    </div>
  );
};

export default TransitList;
