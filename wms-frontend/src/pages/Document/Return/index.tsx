import React, { useEffect, useRef, useState } from 'react';
import { PageContainer, ProTable } from '@ant-design/pro-components';
import type { ActionType, ProColumns } from '@ant-design/pro-components';
import {
  Button,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
} from 'antd';
import {
  CheckOutlined,
  EyeOutlined,
  InboxOutlined,
  MinusCircleOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import request, { isStaleError } from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';

type ReturnStatus = 'EXPECTED' | 'RECEIVED' | 'INSPECTING' | 'COMPLETED' | 'CANCELLED';

interface ReturnRow {
  id: string;
  returnNo: string;
  warehouseId: string;
  warehouseCode?: string | null;
  warehouseName?: string | null;
  customerId: string;
  customerName: string;
  outboundOrderId?: string | null;
  originalOrderNo?: string | null;
  carrier?: string | null;
  trackingNo?: string | null;
  reason?: string | null;
  status: ReturnStatus;
  expectedQty: number;
  receivedQty: number;
  totalWeightKg?: number | null;
  receivedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
}

const STATUS_VALUE_ENUM = {
  EXPECTED: { text: '预报中', status: 'Processing' },
  RECEIVED: { text: '已收货', status: 'Warning' },
  INSPECTING: { text: '质检中', status: 'Warning' },
  COMPLETED: { text: '已完成', status: 'Success' },
  CANCELLED: { text: '已取消', status: 'Default' },
};

const fmtDate = (v?: string | null) => (v ? v.replace('T', ' ').slice(0, 19) : '—');

const ReturnManage: React.FC = () => {
  const actionRef = useRef<ActionType>(null);
  const canCreate = useCan('return.create');
  const canOperate = useCan('return.operate');
  const canCancel = useCan('return.cancel');

  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createForm] = Form.useForm();
  const [warehouses, setWarehouses] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [customers, setCustomers] = useState<Array<{ id: string; customerCode?: string; code?: string; name: string }>>([]);
  const [products, setProducts] = useState<Array<{ id: string; sku: string; name: string; customerId: string }>>([]);
  const [carriers, setCarriers] = useState<string[]>([]);
  const selectedCustomerId = Form.useWatch('customerId', createForm);

  const [detailOpen, setDetailOpen] = useState(false);
  const [detailData, setDetailData] = useState<any>(null);

  const [receiveTarget, setReceiveTarget] = useState<any>(null);
  const [receiveForm] = Form.useForm();
  const [receiving, setReceiving] = useState(false);

  const [completeTarget, setCompleteTarget] = useState<any>(null);
  const [completeForm] = Form.useForm();
  const [completing, setCompleting] = useState(false);
  const [locations, setLocations] = useState<Array<{ id: string; code: string; zone?: string; status: string }>>([]);

  const reload = () => actionRef.current?.reload();

  const fetchReturns = async (params: any) => {
    const res: any = await request.get('/returns', {
      params: {
        page: params.current ?? 1,
        pageSize: params.pageSize ?? 15,
        status: params.status || undefined,
        keyword: params.returnNo || params.originalOrderNo || params.trackingNo || undefined,
      },
    });
    return {
      data: res?.data ?? [],
      success: true,
      total: res?.pagination?.total ?? 0,
    };
  };

  const openCreate = async () => {
    setCreateOpen(true);
    try {
      const [whRes, custRes, prodRes, carRes]: any[] = await Promise.all([
        request.get('/warehouses'),
        request.get('/customers', { params: { pageSize: 200 } }),
        request.get('/products', { params: { pageSize: 200 } }),
        request.get('/outbound-orders/carriers'),
      ]);
      setWarehouses((whRes?.data ?? []).filter((w: any) => w.isActive !== false));
      setCustomers(custRes?.data ?? []);
      setProducts(prodRes?.data ?? []);
      setCarriers(carRes?.data ?? []);
    } catch {
      // request interceptor surfaces errors
    }
  };

  const submitCreate = async () => {
    try {
      const vals = await createForm.validateFields();
      setCreating(true);
      await request.post('/returns', {
        warehouseId: vals.warehouseId,
        customerId: vals.customerId,
        originalOrderNo: vals.originalOrderNo || undefined,
        carrier: vals.carrier || undefined,
        trackingNo: vals.trackingNo || undefined,
        reason: vals.reason || undefined,
        remark: vals.remark || undefined,
        items: (vals.items ?? []).map((it: any) => ({
          productId: it.productId,
          expectedQty: Number(it.expectedQty),
        })),
      });
      message.success('退货预报已创建');
      setCreateOpen(false);
      createForm.resetFields();
      reload();
    } catch (err: any) {
      if (err?.errorFields) return;
    } finally {
      setCreating(false);
    }
  };

  const openDetail = async (id: string) => {
    setDetailOpen(true);
    try {
      const res: any = await request.get(`/returns/${id}`);
      setDetailData(res?.data ?? null);
    } catch {
      setDetailData(null);
    }
  };

  const openReceive = async (row: ReturnRow) => {
    try {
      const res: any = await request.get(`/returns/${row.id}`);
      const d = res?.data;
      if (!d) return;
      setReceiveTarget(d);
    } catch (err) {
      if (isStaleError(err)) reload();
    }
  };

  useEffect(() => {
    if (!receiveTarget) return;
    receiveForm.setFieldsValue({
      totalWeightKg: receiveTarget.totalWeightKg ?? undefined,
      remark: receiveTarget.remark ?? undefined,
      items: (receiveTarget.items ?? []).map((it: any) => ({
        itemId: it.id,
        sku: it.product?.sku,
        productName: it.product?.name,
        expectedQty: it.expectedQty,
        receivedQty: it.expectedQty,
      })),
    });
  }, [receiveTarget, receiveForm]);

  const submitReceive = async () => {
    if (!receiveTarget) return;
    try {
      const vals = await receiveForm.validateFields();
      setReceiving(true);
      await request.post(`/returns/${receiveTarget.id}/receive`, {
        totalWeightKg: vals.totalWeightKg ? Number(vals.totalWeightKg) : undefined,
        remark: vals.remark || undefined,
        items: (vals.items ?? []).map((it: any) => ({
          itemId: it.itemId,
          receivedQty: Number(it.receivedQty),
        })),
      });
      message.success(`退货单 ${receiveTarget.returnNo} 已完成收货`);
      setReceiveTarget(null);
      reload();
    } catch (err: any) {
      if (err?.errorFields) return;
      if (isStaleError(err)) {
        setReceiveTarget(null);
        reload();
      }
    } finally {
      setReceiving(false);
    }
  };

  const openComplete = async (row: ReturnRow) => {
    try {
      const [retRes, locRes]: any[] = await Promise.all([
        request.get(`/returns/${row.id}`),
        request.get('/locations', { params: { warehouseId: row.warehouseId, pageSize: 200 } }),
      ]);
      const d = retRes?.data;
      if (!d) return;
      setLocations(
        (locRes?.data ?? []).filter((l: any) => l.status !== 'DISABLED' && l.status !== 'RESERVED'),
      );
      setCompleteTarget(d);
    } catch (err) {
      if (isStaleError(err)) reload();
    }
  };

  useEffect(() => {
    if (!completeTarget) return;
    completeForm.setFieldsValue({
      remark: completeTarget.remark ?? undefined,
      items: (completeTarget.items ?? [])
        .filter((it: any) => it.receivedQty > 0)
        .map((it: any) => ({
          itemId: it.id,
          sku: it.product?.sku,
          productName: it.product?.name,
          receivedQty: it.receivedQty,
          goodQty: it.goodQty || it.damagedQty || it.scrapQty ? it.goodQty : it.receivedQty,
          damagedQty: it.damagedQty ?? 0,
          scrapQty: it.scrapQty ?? 0,
          goodLocationId: it.goodLocationId ?? undefined,
          damagedLocationId: it.damagedLocationId ?? undefined,
          gradeNote: it.gradeNote ?? undefined,
        })),
    });
  }, [completeTarget, completeForm]);

  const submitComplete = async () => {
    if (!completeTarget) return;
    try {
      const vals = await completeForm.validateFields();
      for (const it of vals.items ?? []) {
        const sum = Number(it.goodQty ?? 0) + Number(it.damagedQty ?? 0) + Number(it.scrapQty ?? 0);
        if (sum !== Number(it.receivedQty)) {
          message.error(`SKU ${it.sku} 良品+残品+报废之和（${sum}）必须等于实收数量（${it.receivedQty}）`);
          return;
        }
        if (Number(it.goodQty) > 0 && !it.goodLocationId) {
          message.error(`SKU ${it.sku} 存在良品，请选择良品回库库位`);
          return;
        }
        if (Number(it.damagedQty) > 0 && !it.damagedLocationId) {
          message.error(`SKU ${it.sku} 存在残品，请选择残品隔离库位`);
          return;
        }
      }
      setCompleting(true);
      await request.post(`/returns/${completeTarget.id}/complete`, {
        remark: vals.remark || undefined,
        items: (vals.items ?? []).map((it: any) => ({
          itemId: it.itemId,
          goodQty: Number(it.goodQty ?? 0),
          damagedQty: Number(it.damagedQty ?? 0),
          scrapQty: Number(it.scrapQty ?? 0),
          goodLocationId: it.goodLocationId || undefined,
          damagedLocationId: it.damagedLocationId || undefined,
          gradeNote: it.gradeNote || undefined,
        })),
      });
      message.success(`退货单 ${completeTarget.returnNo} 已完成质检回库`);
      setCompleteTarget(null);
      reload();
    } catch (err: any) {
      if (err?.errorFields) return;
      if (isStaleError(err)) {
        setCompleteTarget(null);
        reload();
      }
    } finally {
      setCompleting(false);
    }
  };

  const cancelReturn = async (id: string) => {
    try {
      await request.post(`/returns/${id}/cancel`);
      message.success('退货单已取消');
      reload();
    } catch (err) {
      if (isStaleError(err)) reload();
    }
  };

  const customerProducts = selectedCustomerId
    ? products.filter((p) => p.customerId === selectedCustomerId)
    : products;

  const columns: ProColumns<ReturnRow>[] = [
    {
      title: '退货单号',
      dataIndex: 'returnNo',
      copyable: true,
      width: 165,
      render: (v) => <span className="font-mono text-sm">{v as string}</span>,
    },
    {
      title: '仓库',
      dataIndex: 'warehouseCode',
      width: 100,
      search: false,
      render: (_, r) => r.warehouseCode || r.warehouseName || '—',
    },
    { title: '客户', dataIndex: 'customerName', width: 140, ellipsis: true, search: false },
    {
      title: '原出库单',
      dataIndex: 'originalOrderNo',
      copyable: true,
      width: 160,
      render: (_, r) => <span className="font-mono text-sm">{r.originalOrderNo || '—'}</span>,
    },
    {
      title: '退回跟踪号',
      dataIndex: 'trackingNo',
      width: 160,
      render: (_, r) => (r.trackingNo ? `${r.carrier ?? ''} ${r.trackingNo}`.trim() : '—'),
    },
    {
      title: '数量(实收/预报)',
      width: 120,
      search: false,
      render: (_, r) => `${r.receivedQty} / ${r.expectedQty}`,
    },
    {
      title: '重量(kg)',
      dataIndex: 'totalWeightKg',
      width: 90,
      search: false,
      render: (_, r) => (r.totalWeightKg !== null && r.totalWeightKg !== undefined ? r.totalWeightKg : '—'),
    },
    { title: '退货原因', dataIndex: 'reason', ellipsis: true, search: false, render: (_, r) => r.reason || '—' },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      valueEnum: STATUS_VALUE_ENUM,
    },
    {
      title: '创建时间',
      dataIndex: 'createdAt',
      width: 165,
      search: false,
      valueType: 'dateTime',
    },
    {
      title: '操作',
      valueType: 'option',
      width: 210,
      fixed: 'right',
      render: (_, r) => {
        const ops: React.ReactNode[] = [
          <a key="view" className="console-primary-action" onClick={() => openDetail(r.id)}>
            <EyeOutlined className="mr-1" />详情
          </a>,
        ];
        if (canOperate && r.status === 'EXPECTED') {
          ops.push(
            <a key="receive" className="console-primary-action" onClick={() => openReceive(r)}>
              <InboxOutlined className="mr-1" />收货登记
            </a>,
          );
        }
        if (canOperate && (r.status === 'RECEIVED' || r.status === 'INSPECTING')) {
          ops.push(
            <a key="complete" className="console-primary-action" onClick={() => openComplete(r)}>
              <CheckOutlined className="mr-1" />质检回库
            </a>,
          );
        }
        if (canCancel && ['EXPECTED', 'RECEIVED', 'INSPECTING'].includes(r.status)) {
          ops.push(
            <Popconfirm key="cancel" title={`确认取消退货单 ${r.returnNo}？`} onConfirm={() => cancelReturn(r.id)}>
              <a className="console-danger-action">取消</a>
            </Popconfirm>,
          );
        }
        return ops;
      },
    },
  ];

  return (
    <PageContainer header={{ title: '退货管理', subTitle: '退货预报 → 收货登记 → 质检分级回库（良品/残品/报废）与计费触发' }}>
      <ProTable<ReturnRow>
        columns={columns}
        actionRef={actionRef}
        cardBordered
        request={fetchReturns}
        rowKey="id"
        scroll={{ x: 1350 }}
        search={{ labelWidth: 'auto', collapsed: false }}
        pagination={{ pageSize: 15 }}
        headerTitle={<Space><span>退货单列表</span></Space>}
        toolBarRender={() => [
          canCreate ? (
            <Button key="create" type="primary" icon={<PlusOutlined />} onClick={openCreate}>
              新建退货预报
            </Button>
          ) : null,
        ]}
      />

      <Modal
        title="新建退货预报"
        open={createOpen}
        onOk={submitCreate}
        confirmLoading={creating}
        onCancel={() => setCreateOpen(false)}
        width={680}
        destroyOnHidden
      >
        <Form form={createForm} layout="vertical" preserve={false} initialValues={{ items: [{ expectedQty: 1 }] }}>
          <Space style={{ width: '100%' }} size={12}>
            <Form.Item name="warehouseId" label="收货仓库" rules={[{ required: true }]} style={{ width: 220 }}>
              <Select
                placeholder="选择仓库"
                options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
              />
            </Form.Item>
            <Form.Item name="customerId" label="客户" rules={[{ required: true }]} style={{ width: 240 }}>
              <Select
                showSearch
                optionFilterProp="label"
                placeholder="选择客户"
                options={customers.map((c) => ({
                  value: c.id,
                  label: `${c.customerCode || c.code || ''} · ${c.name}`,
                }))}
                onChange={() => createForm.setFieldValue('items', [{ expectedQty: 1 }])}
              />
            </Form.Item>
            <Form.Item name="originalOrderNo" label="原出库单号" style={{ width: 160 }}>
              <Input placeholder="选填" />
            </Form.Item>
          </Space>
          <Space style={{ width: '100%' }} size={12}>
            <Form.Item name="carrier" label="退回承运商" style={{ width: 200 }}>
              <Select
                allowClear
                showSearch
                placeholder="选择承运商"
                options={carriers.map((c) => ({ value: c, label: c }))}
              />
            </Form.Item>
            <Form.Item name="trackingNo" label="退回跟踪号" style={{ width: 220 }}>
              <Input placeholder="扫码或录入跟踪号" />
            </Form.Item>
            <Form.Item name="reason" label="退货原因" style={{ width: 200 }}>
              <Input placeholder="买家拒签/地址错误等" />
            </Form.Item>
          </Space>
          <Form.List name="items">
            {(fields, { add, remove }) => (
              <div>
                <div className="font-medium mb-2">退货商品明细</div>
                {fields.map(({ key, name, ...rest }) => (
                  <Space key={key} align="baseline" className="flex mb-2">
                    <Form.Item {...rest} name={[name, 'productId']} rules={[{ required: true, message: '请选择 SKU' }]} style={{ width: 380 }}>
                      <Select
                        showSearch
                        optionFilterProp="label"
                        placeholder="选择 SKU"
                        options={customerProducts.map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))}
                      />
                    </Form.Item>
                    <Form.Item {...rest} name={[name, 'expectedQty']} rules={[{ required: true }]}>
                      <InputNumber min={1} precision={0} placeholder="数量" />
                    </Form.Item>
                    {fields.length > 1 && <MinusCircleOutlined onClick={() => remove(name)} />}
                  </Space>
                ))}
                <Button type="dashed" onClick={() => add({ expectedQty: 1 })} icon={<PlusOutlined />}>
                  添加商品
                </Button>
              </div>
            )}
          </Form.List>
          <Form.Item name="remark" label="备注" className="mt-3">
            <Input.TextArea rows={2} maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={receiveTarget ? `退货收货登记 · ${receiveTarget.returnNo}` : '退货收货'}
        open={!!receiveTarget}
        onOk={submitReceive}
        confirmLoading={receiving}
        onCancel={() => setReceiveTarget(null)}
        width={640}
        destroyOnHidden
      >
        <Form form={receiveForm} layout="vertical">
          <Form.Item name="totalWeightKg" label="退回包裹实际总重 (kg，留空则按商品重量推算)">
            <InputNumber min={0.001} precision={3} style={{ width: 240 }} placeholder="例如 1.500" />
          </Form.Item>
          <Form.List name="items">
            {(fields) => (
              <Table
                rowKey="name"
                pagination={false}
                size="small"
                dataSource={fields}
                columns={[
                  {
                    title: 'SKU / 商品',
                    render: (_: any, field: any) => {
                      const row = receiveForm.getFieldValue(['items', field.name]);
                      return `${row?.sku ?? ''} · ${row?.productName ?? ''}`;
                    },
                  },
                  {
                    title: '预报数量',
                    width: 90,
                    render: (_: any, field: any) => receiveForm.getFieldValue(['items', field.name])?.expectedQty,
                  },
                  {
                    title: '实收数量',
                    width: 140,
                    render: (_: any, field: any) => {
                      const row = receiveForm.getFieldValue(['items', field.name]);
                      return (
                        <Form.Item name={[field.name, 'receivedQty']} noStyle rules={[{ required: true }]}>
                          <InputNumber min={0} max={row?.expectedQty} precision={0} />
                        </Form.Item>
                      );
                    },
                  },
                ]}
              />
            )}
          </Form.List>
          <Form.Item name="remark" label="收货备注" className="mt-3">
            <Input maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={completeTarget ? `质检分级与回库 · ${completeTarget.returnNo}` : '质检回库'}
        open={!!completeTarget}
        onOk={submitComplete}
        confirmLoading={completing}
        onCancel={() => setCompleteTarget(null)}
        width={880}
        destroyOnHidden
      >
        <Form form={completeForm} layout="vertical">
          <Form.List name="items">
            {(fields) => (
              <Table
                rowKey="name"
                pagination={false}
                size="small"
                scroll={{ x: 800 }}
                dataSource={fields}
                columns={[
                  {
                    title: 'SKU',
                    width: 160,
                    render: (_: any, field: any) => {
                      const row = completeForm.getFieldValue(['items', field.name]);
                      return (
                        <div>
                          <div className="wms-mono text-xs">{row?.sku}</div>
                          <div className="text-xs text-wms-ink-muted wms-mono">实收 {row?.receivedQty} 件</div>
                        </div>
                      );
                    },
                  },
                  {
                    title: '良品',
                    width: 80,
                    render: (_: any, field: any) => (
                      <Form.Item name={[field.name, 'goodQty']} noStyle>
                        <InputNumber min={0} precision={0} style={{ width: 65 }} />
                      </Form.Item>
                    ),
                  },
                  {
                    title: '残品',
                    width: 80,
                    render: (_: any, field: any) => (
                      <Form.Item name={[field.name, 'damagedQty']} noStyle>
                        <InputNumber min={0} precision={0} style={{ width: 65 }} />
                      </Form.Item>
                    ),
                  },
                  {
                    title: '报废',
                    width: 80,
                    render: (_: any, field: any) => (
                      <Form.Item name={[field.name, 'scrapQty']} noStyle>
                        <InputNumber min={0} precision={0} style={{ width: 65 }} />
                      </Form.Item>
                    ),
                  },
                  {
                    title: '良品回库库位',
                    width: 170,
                    render: (_: any, field: any) => (
                      <Form.Item name={[field.name, 'goodLocationId']} noStyle>
                        <Select
                          allowClear
                          showSearch
                          optionFilterProp="label"
                          placeholder="良品库位"
                          style={{ width: 155 }}
                          options={locations.map((l) => ({ value: l.id, label: `${l.code} (${l.status})` }))}
                        />
                      </Form.Item>
                    ),
                  },
                  {
                    title: '残品隔离库位',
                    width: 170,
                    render: (_: any, field: any) => (
                      <Form.Item name={[field.name, 'damagedLocationId']} noStyle>
                        <Select
                          allowClear
                          showSearch
                          optionFilterProp="label"
                          placeholder="残品库位"
                          style={{ width: 155 }}
                          options={locations.map((l) => ({ value: l.id, label: `${l.code} (${l.status})` }))}
                        />
                      </Form.Item>
                    ),
                  },
                ]}
              />
            )}
          </Form.List>
          <Form.Item name="remark" label="质检备注" className="mt-3">
            <Input maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        title={detailData ? `退货单 ${detailData.returnNo}` : '退货单详情'}
        width="min(760px, 100vw)"
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
      >
        {detailData && (
          <div className="flex flex-col gap-4">
            <Descriptions size="small" column={2} bordered>
              <Descriptions.Item label="退货单号">{detailData.returnNo}</Descriptions.Item>
              <Descriptions.Item label="状态">{(STATUS_VALUE_ENUM as any)[detailData.status]?.text ?? detailData.status}</Descriptions.Item>
              <Descriptions.Item label="仓库">{detailData.warehouseCode || '—'}</Descriptions.Item>
              <Descriptions.Item label="客户">{detailData.customerName}</Descriptions.Item>
              <Descriptions.Item label="原出库单">{detailData.originalOrderNo || '—'}</Descriptions.Item>
              <Descriptions.Item label="承运/跟踪号">{detailData.trackingNo ? `${detailData.carrier ?? ''} ${detailData.trackingNo}` : '—'}</Descriptions.Item>
              <Descriptions.Item label="总重量(kg)">{detailData.totalWeightKg ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="退货原因">{detailData.reason || '—'}</Descriptions.Item>
              <Descriptions.Item label="收货时间">{fmtDate(detailData.receivedAt)}</Descriptions.Item>
              <Descriptions.Item label="完成时间">{fmtDate(detailData.completedAt)}</Descriptions.Item>
            </Descriptions>
            <Table
              rowKey="id"
              pagination={false}
              size="small"
              dataSource={detailData.items ?? []}
              columns={[
                { title: 'SKU', render: (_, it: any) => it.product?.sku },
                { title: '品名', render: (_, it: any) => it.product?.name },
                { title: '预报', dataIndex: 'expectedQty', width: 65 },
                { title: '实收', dataIndex: 'receivedQty', width: 65 },
                { title: '良品', dataIndex: 'goodQty', width: 65 },
                { title: '残品', dataIndex: 'damagedQty', width: 65 },
                { title: '报废', dataIndex: 'scrapQty', width: 65 },
                { title: '良品库位', render: (_, it: any) => it.goodLocation?.code || '—' },
                { title: '残品库位', render: (_, it: any) => it.damagedLocation?.code || '—' },
              ]}
            />
          </div>
        )}
      </Drawer>
    </PageContainer>
  );
};

export default ReturnManage;
