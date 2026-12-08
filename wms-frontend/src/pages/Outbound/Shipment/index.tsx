import React, { useRef, useState } from 'react';
import { PageContainer, ProTable } from '@ant-design/pro-components';
import type { ActionType, ProColumns } from '@ant-design/pro-components';
import {
  Button,
  Card,
  Col,
  Descriptions,
  Drawer,
  Form,
  Input,
  Modal,
  Popconfirm,
  Row,
  Select,
  Space,
  Statistic,
  Table,
} from 'antd';
import {
  CheckOutlined,
  DeleteOutlined,
  EyeOutlined,
  PlusOutlined,
  PrinterOutlined,
  SendOutlined,
} from '@ant-design/icons';
import request, { isStaleError } from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';

type ManifestStatus = 'DRAFT' | 'READY' | 'HANDED_OVER' | 'CANCELLED';

interface ManifestRow {
  id: string;
  manifestNo: string;
  warehouseId: string;
  warehouseCode?: string | null;
  carrier: string;
  batchLabel?: string | null;
  status: ManifestStatus;
  orderCount: number;
  boxCount: number;
  totalWeightKg: number;
  driverName?: string | null;
  driverPhone?: string | null;
  vehicleNo?: string | null;
  handedOverAt?: string | null;
  handedOverBy?: string | null;
  createdAt: string;
}

const STATUS_ENUM = {
  DRAFT: { text: '草稿', status: 'Default' },
  READY: { text: '待交接', status: 'Warning' },
  HANDED_OVER: { text: '已交接', status: 'Success' },
  CANCELLED: { text: '已取消', status: 'Error' },
};

const fmtDate = (v?: string | null) => (v ? v.replace('T', ' ').slice(0, 19) : '—');

const ShipmentMain: React.FC = () => {
  const actionRef = useRef<ActionType>(null);
  const canManage = useCan('shipment.manage');
  const canCancel = useCan('shipment.cancel');

  const [summary, setSummary] = useState({
    pendingHandover: 0,
    todayHandedOver: 0,
    todayOrders: 0,
    todayWeightKg: 0,
  });

  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createForm] = Form.useForm();
  const [warehouses, setWarehouses] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [carriers, setCarriers] = useState<string[]>([]);
  const [eligibleOrders, setEligibleOrders] = useState<any[]>([]);
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);

  const [detailOpen, setDetailOpen] = useState(false);
  const [detailData, setDetailData] = useState<any>(null);
  const [scanCode, setScanCode] = useState('');
  const [addingScan, setAddingScan] = useState(false);

  const [handoverTarget, setHandoverTarget] = useState<ManifestRow | null>(null);
  const [handoverForm] = Form.useForm();
  const [handingOver, setHandingOver] = useState(false);

  const reload = () => actionRef.current?.reload();

  const fetchShipments = async (params: any) => {
    const res: any = await request.get('/shipments', {
      params: {
        page: params.current ?? 1,
        pageSize: params.pageSize ?? 15,
        status: params.status || undefined,
        carrier: params.carrier || undefined,
        keyword: params.manifestNo || undefined,
      },
    });
    if (res?.summary) setSummary(res.summary);
    return {
      data: res?.data ?? [],
      success: true,
      total: res?.pagination?.total ?? 0,
    };
  };

  const loadEligible = async (warehouseId?: string, carrier?: string) => {
    if (!warehouseId || !carrier) {
      setEligibleOrders([]);
      setSelectedOrderIds([]);
      return;
    }
    try {
      const res: any = await request.get('/shipments/eligible-orders', {
        params: { warehouseId, carrier },
      });
      setEligibleOrders(res?.data ?? []);
      setSelectedOrderIds([]);
    } catch {
      setEligibleOrders([]);
    }
  };

  const openCreate = async () => {
    setCreateOpen(true);
    setEligibleOrders([]);
    setSelectedOrderIds([]);
    try {
      const [whRes, carRes]: any[] = await Promise.all([
        request.get('/warehouses'),
        request.get('/outbound-orders/carriers'),
      ]);
      const activeWh = (whRes?.data ?? []).filter((w: any) => w.isActive !== false);
      setWarehouses(activeWh);
      setCarriers(carRes?.data ?? []);
    } catch {
      // handled by interceptor
    }
  };

  const submitCreate = async () => {
    try {
      const vals = await createForm.validateFields();
      setCreating(true);
      await request.post('/shipments', {
        warehouseId: vals.warehouseId,
        carrier: vals.carrier,
        batchLabel: vals.batchLabel || undefined,
        remark: vals.remark || undefined,
        outboundOrderIds: selectedOrderIds,
      });
      message.success('承运商交接单已创建');
      setCreateOpen(false);
      createForm.resetFields();
      setSelectedOrderIds([]);
      reload();
    } catch (err: any) {
      if (err?.errorFields) return;
    } finally {
      setCreating(false);
    }
  };

  const openDetail = async (id: string) => {
    setDetailOpen(true);
    setScanCode('');
    try {
      const res: any = await request.get(`/shipments/${id}`);
      setDetailData(res?.data ?? null);
    } catch {
      setDetailData(null);
    }
  };

  const handleScanAdd = async () => {
    if (!detailData || !scanCode.trim()) return;
    setAddingScan(true);
    try {
      await request.post(`/shipments/${detailData.id}/orders`, {
        trackingNos: [scanCode.trim()],
      });
      message.success(`已加入 ${scanCode.trim()}`);
      setScanCode('');
      await openDetail(detailData.id);
      reload();
    } catch (err) {
      if (isStaleError(err)) {
        await openDetail(detailData.id);
        reload();
      }
    } finally {
      setAddingScan(false);
    }
  };

  const handleRemoveOrder = async (outboundOrderId: string) => {
    if (!detailData) return;
    try {
      await request.delete(`/shipments/${detailData.id}/orders/${outboundOrderId}`);
      message.success('已从交接单移除');
      await openDetail(detailData.id);
      reload();
    } catch (err) {
      if (isStaleError(err)) {
        await openDetail(detailData.id);
        reload();
      }
    }
  };

  const handleMarkReady = async (id: string) => {
    try {
      await request.post(`/shipments/${id}/ready`);
      message.success('交接单已封批，等待司机交接');
      if (detailOpen && detailData?.id === id) await openDetail(id);
      reload();
    } catch (err) {
      if (isStaleError(err)) reload();
    }
  };

  const submitHandover = async () => {
    if (!handoverTarget) return;
    try {
      const vals = await handoverForm.validateFields();
      setHandingOver(true);
      await request.post(`/shipments/${handoverTarget.id}/handover`, {
        driverName: vals.driverName,
        driverPhone: vals.driverPhone || undefined,
        vehicleNo: vals.vehicleNo || undefined,
        remark: vals.remark || undefined,
      });
      message.success(`交接单 ${handoverTarget.manifestNo} 已完成司机签收`);
      const targetId = handoverTarget.id;
      setHandoverTarget(null);
      handoverForm.resetFields();
      if (detailOpen && detailData?.id === targetId) await openDetail(targetId);
      reload();
    } catch (err: any) {
      if (err?.errorFields) return;
      if (isStaleError(err)) {
        setHandoverTarget(null);
        reload();
      }
    } finally {
      setHandingOver(false);
    }
  };

  const handleCancel = async (id: string) => {
    try {
      await request.post(`/shipments/${id}/cancel`);
      message.success('交接单已取消');
      if (detailOpen && detailData?.id === id) await openDetail(id);
      reload();
    } catch (err) {
      if (isStaleError(err)) reload();
    }
  };

  const columns: ProColumns<ManifestRow>[] = [
    {
      title: '交接单号',
      dataIndex: 'manifestNo',
      copyable: true,
      width: 170,
      render: (v) => <span className="font-mono text-sm">{v as string}</span>,
    },
    {
      title: '仓库',
      dataIndex: 'warehouseCode',
      width: 100,
      search: false,
      render: (_, r) => r.warehouseCode || '—',
    },
    { title: '承运商', dataIndex: 'carrier', width: 130 },
    { title: '批次', dataIndex: 'batchLabel', width: 110, search: false, render: (_, r) => r.batchLabel || '—' },
    { title: '订单数', dataIndex: 'orderCount', width: 85, search: false },
    { title: '箱数', dataIndex: 'boxCount', width: 75, search: false },
    {
      title: '总重(kg)',
      dataIndex: 'totalWeightKg',
      width: 100,
      search: false,
      render: (_, r) => `${Number(r.totalWeightKg).toFixed(3)} kg`,
    },
    { title: '司机/车牌', width: 140, search: false, render: (_, r) => r.driverName ? `${r.driverName}${r.vehicleNo ? ` (${r.vehicleNo})` : ''}` : '—' },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      valueEnum: STATUS_ENUM,
    },
    { title: '交接时间', dataIndex: 'handedOverAt', width: 160, search: false, render: (_, r) => fmtDate(r.handedOverAt) },
    {
      title: '操作',
      valueType: 'option',
      width: 220,
      fixed: 'right',
      render: (_, r) => {
        const ops: React.ReactNode[] = [
          <a key="view" className="console-primary-action" onClick={() => openDetail(r.id)}>
            <EyeOutlined className="mr-1" />明细
          </a>,
        ];
        if (canManage && r.status === 'DRAFT') {
          ops.push(
            <Popconfirm key="ready" title={`封批交接单 ${r.manifestNo}？封批后不可再增删订单`} onConfirm={() => handleMarkReady(r.id)}>
              <a className="console-primary-action"><CheckOutlined className="mr-1" />封批</a>
            </Popconfirm>,
          );
        }
        if (canManage && (r.status === 'DRAFT' || r.status === 'READY')) {
          ops.push(
            <a
              key="handover"
              className="console-primary-action"
              onClick={() => {
                setHandoverTarget(r);
                handoverForm.resetFields();
              }}
            >
              <SendOutlined className="mr-1" />交接签收
            </a>,
          );
        }
        if (canCancel && (r.status === 'DRAFT' || r.status === 'READY')) {
          ops.push(
            <Popconfirm key="cancel" title={`确认取消交接单 ${r.manifestNo}？`} onConfirm={() => handleCancel(r.id)}>
              <a className="console-danger-action">取消</a>
            </Popconfirm>,
          );
        }
        return ops;
      },
    },
  ];

  return (
    <PageContainer header={{ title: '承运商交接单', subTitle: '按承运商汇总已发运包裹，打印交接清单并记录司机/车牌签收' }}>
      <Row gutter={16} className="mb-4">
        {[
          { label: '待交接批次', value: summary.pendingHandover, color: 'var(--wms-status-picking)' },
          { label: '今日已交接', value: summary.todayHandedOver, color: 'var(--wms-status-outbound)' },
          { label: '今日揽收单数', value: summary.todayOrders, color: 'var(--wms-accent)' },
          { label: '今日总重量', value: `${summary.todayWeightKg} kg`, color: 'var(--wms-ink)' },
        ].map((s) => (
          <Col key={s.label} xs={12} md={6}>
            <Card size="small" className="text-center">
              <Statistic title={s.label} value={s.value} valueStyle={{ color: s.color, fontSize: 22 }} />
            </Card>
          </Col>
        ))}
      </Row>

      <ProTable<ManifestRow>
        columns={columns}
        actionRef={actionRef}
        cardBordered
        request={fetchShipments}
        rowKey="id"
        scroll={{ x: 1350 }}
        search={{ labelWidth: 'auto', collapsed: false }}
        pagination={{ pageSize: 15 }}
        headerTitle={<Space><SendOutlined className="text-wms-accent" /><span>交接单列表</span></Space>}
        toolBarRender={() => [
          canManage ? (
            <Button key="add" type="primary" icon={<PlusOutlined />} onClick={openCreate}>
              新建交接单
            </Button>
          ) : null,
        ]}
      />

      <Modal
        title="新建承运商交接单"
        open={createOpen}
        onOk={submitCreate}
        confirmLoading={creating}
        onCancel={() => setCreateOpen(false)}
        width={780}
        destroyOnHidden
      >
        <Form form={createForm} layout="vertical" preserve={false}>
          <Space style={{ width: '100%' }} size={12}>
            <Form.Item name="warehouseId" label="发货仓库" rules={[{ required: true }]} style={{ width: 220 }}>
              <Select
                placeholder="选择仓库"
                options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
                onChange={(whId) => loadEligible(whId, createForm.getFieldValue('carrier'))}
              />
            </Form.Item>
            <Form.Item name="carrier" label="承运商" rules={[{ required: true }]} style={{ width: 200 }}>
              <Select
                showSearch
                placeholder="选择承运商"
                options={carriers.map((c) => ({ value: c, label: c }))}
                onChange={(car) => loadEligible(createForm.getFieldValue('warehouseId'), car)}
              />
            </Form.Item>
            <Form.Item name="batchLabel" label="批次标签（如 早班/晚班）" style={{ width: 180 }}>
              <Input placeholder="选填" />
            </Form.Item>
          </Space>
          <div className="font-medium mb-2">可选待交接已发货订单（也可建单后再扫码加入）</div>
          <Table
            rowKey="id"
            size="small"
            pagination={{ pageSize: 5 }}
            dataSource={eligibleOrders}
            rowSelection={{
              selectedRowKeys: selectedOrderIds,
              onChange: (keys) => setSelectedOrderIds(keys as string[]),
            }}
            columns={[
              { title: '出库单号', dataIndex: 'orderNo', width: 150 },
              { title: '跟踪号', dataIndex: 'trackingNo', width: 160 },
              { title: '客户', dataIndex: 'customerName', ellipsis: true },
              { title: '箱数', dataIndex: 'boxCount', width: 65 },
              { title: '重量(kg)', dataIndex: 'weightKg', width: 90 },
            ]}
          />
          <Form.Item name="remark" label="备注" className="mt-3">
            <Input maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={handoverTarget ? `承运商交接签收 · ${handoverTarget.manifestNo}` : '交接签收'}
        open={!!handoverTarget}
        onOk={submitHandover}
        confirmLoading={handingOver}
        onCancel={() => setHandoverTarget(null)}
        destroyOnHidden
      >
        <Form form={handoverForm} layout="vertical" preserve={false}>
          <Form.Item name="driverName" label="司机 / 承运商签收人" rules={[{ required: true, message: '请填写司机姓名' }]}>
            <Input placeholder="例如 Mike Chen" />
          </Form.Item>
          <Form.Item name="driverPhone" label="联系电话（选填）">
            <Input />
          </Form.Item>
          <Form.Item name="vehicleNo" label="车牌号（选填）">
            <Input />
          </Form.Item>
          <Form.Item name="remark" label="交接备注（选填）">
            <Input.TextArea rows={2} maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        title={detailData ? `交接单 ${detailData.manifestNo}` : '交接单详情'}
        width="min(820px, 100vw)"
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        extra={
          <Space>
            <Button icon={<PrinterOutlined />} onClick={() => window.print()}>
              打印交接单
            </Button>
          </Space>
        }
      >
        {detailData && (
          <div className="flex flex-col gap-4">
            <Descriptions size="small" column={2} bordered>
              <Descriptions.Item label="交接单号">{detailData.manifestNo}</Descriptions.Item>
              <Descriptions.Item label="状态">{(STATUS_ENUM as any)[detailData.status]?.text ?? detailData.status}</Descriptions.Item>
              <Descriptions.Item label="仓库">{detailData.warehouseCode || '—'}</Descriptions.Item>
              <Descriptions.Item label="承运商">{detailData.carrier}</Descriptions.Item>
              <Descriptions.Item label="订单数 / 箱数">{detailData.orderCount} 单 / {detailData.boxCount} 箱</Descriptions.Item>
              <Descriptions.Item label="总重">{detailData.totalWeightKg} kg</Descriptions.Item>
              <Descriptions.Item label="司机 / 车牌">{detailData.driverName ? `${detailData.driverName}${detailData.vehicleNo ? ` (${detailData.vehicleNo})` : ''}` : '—'}</Descriptions.Item>
              <Descriptions.Item label="交接时间">{fmtDate(detailData.handedOverAt)}</Descriptions.Item>
            </Descriptions>

            {canManage && detailData.status === 'DRAFT' && (
              <Space>
                <Input
                  value={scanCode}
                  onChange={(e) => setScanCode(e.target.value)}
                  onPressEnter={handleScanAdd}
                  placeholder="扫描或输入跟踪号 / 出库单号加入"
                  style={{ width: 320 }}
                />
                <Button type="primary" loading={addingScan} onClick={handleScanAdd}>
                  扫码加入
                </Button>
              </Space>
            )}

            <Table
              rowKey="id"
              pagination={false}
              size="small"
              dataSource={detailData.items ?? []}
              columns={[
                { title: '出库单号', dataIndex: 'orderNo', width: 160 },
                { title: '跟踪号', dataIndex: 'trackingNo', width: 170, render: (v) => v || '—' },
                { title: '客户', dataIndex: 'customerName', ellipsis: true },
                { title: '箱数', dataIndex: 'boxCount', width: 65 },
                { title: '重量(kg)', dataIndex: 'weightKg', width: 95 },
                ...(canManage && detailData.status === 'DRAFT'
                  ? [
                      {
                        title: '操作',
                        width: 80,
                        render: (_: any, it: any) => (
                          <Popconfirm title="确认移出？" onConfirm={() => handleRemoveOrder(it.outboundOrderId)}>
                            <a className="console-danger-action"><DeleteOutlined /></a>
                          </Popconfirm>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
          </div>
        )}
      </Drawer>
    </PageContainer>
  );
};

export default ShipmentMain;
