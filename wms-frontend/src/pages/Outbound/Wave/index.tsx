import React, { useRef, useState } from 'react';
import { PageContainer, ProTable } from '@ant-design/pro-components';
import type { ActionType, ProColumns } from '@ant-design/pro-components';
import { Button, DatePicker, Drawer, Form, InputNumber, Modal, Popconfirm, Select, Space, Table, Tag, Empty, Spin } from 'antd';
import { PlusOutlined, ThunderboltOutlined } from '@ant-design/icons';
import request from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';

type WaveStatus = 'PENDING' | 'RELEASED' | 'COMPLETED' | 'CANCELLED';

interface WaveRow {
  id: string;
  waveNo: string;
  strategy: 'PICK_AND_PASS' | 'BATCH_SOW';
  status: WaveStatus;
  orderCount: number;
  createdAt: string;
}

interface WarehouseOpt { id: string; code: string; name: string }
interface AllocatedOrderOpt { id: string; orderNo: string; warehouseId: string; customerName: string; totalItems: number }

// Pick-list shapes returned by GET /waves/:id/pick-list (strategy-dependent).
interface PickLine { sku: string; productName: string; locationCode: string; pickSeq?: number | null; qty: number }
interface SowEntry { orderNo: string; qty: number }
interface PickListData {
  waveNo: string;
  strategy: 'PICK_AND_PASS' | 'BATCH_SOW';
  orders?: Array<{ orderNo: string; lines: PickLine[] }>;            // 摘果
  lines?: Array<{ sku: string; productName: string; locationCode: string; pickSeq?: number | null; totalQty: number; sow: SowEntry[] }>; // 播种
}

// Mirrors backend WAVE_TRANSITIONS — list-page actions only.
const ACTIONS: Partial<Record<WaveStatus, Array<{ key: string; label: string; endpoint: string; danger?: boolean }>>> = {
  PENDING: [
    { key: 'release', label: '发放拣货', endpoint: 'release' },
    { key: 'cancel', label: '取消', endpoint: 'cancel', danger: true },
  ],
  RELEASED: [
    { key: 'complete', label: '完成波次', endpoint: 'complete' },
  ],
};

const WaveList: React.FC = () => {
  const actionRef = useRef<ActionType>(null);
  const canManageWaves = useCan('wave.manage'); // create/release/complete/cancel — OPS roles only (mirrors waves.controller)
  const [pickOpen, setPickOpen] = useState(false);
  const [pickLoading, setPickLoading] = useState(false);
  const [pickData, setPickData] = useState<PickListData | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [warehouses, setWarehouses] = useState<WarehouseOpt[]>([]);
  const [allocatedOrders, setAllocatedOrders] = useState<AllocatedOrderOpt[]>([]);
  const [form] = Form.useForm();
  const selectedWarehouseId = Form.useWatch('warehouseId', form);

  const [autoOpen, setAutoOpen] = useState(false);
  const [autoLoading, setAutoLoading] = useState(false);
  const [autoPreview, setAutoPreview] = useState<any>(null);
  const [autoCarriers, setAutoCarriers] = useState<string[]>([]);
  const [autoForm] = Form.useForm();

  const fetchWaves = async (params: any) => {
    const { current, pageSize, ...rest } = params || {};
    const res: any = await request.get('/waves', { params: { page: current, pageSize, ...rest } });
    return {
      data: res?.data ?? [],
      success: true,
      total: res?.pagination?.total ?? (res?.data?.length ?? 0),
    };
  };

  const openCreateModal = async () => {
    form.resetFields();
    form.setFieldsValue({ strategy: 'PICK_AND_PASS' });
    setCreateOpen(true);
    try {
      const [whRes, ordRes]: any = await Promise.all([
        request.get('/warehouses'),
        request.get('/outbound-orders', { params: { status: 'ALLOCATED', pageSize: 100 } }),
      ]);
      setWarehouses(whRes?.data ?? []);
      setAllocatedOrders(ordRes?.data ?? []);
    } catch {
      // request interceptor handles toast
    }
  };

  const submitCreate = async () => {
    try {
      const vals = await form.validateFields();
      setCreating(true);
      await request.post('/waves', {
        warehouseId: vals.warehouseId,
        strategy: vals.strategy,
        orderIds: vals.orderIds,
      });
      message.success('波次创建成功');
      setCreateOpen(false);
      form.resetFields();
      actionRef.current?.reload();
    } catch (err: any) {
      if (err?.errorFields) return;
    } finally {
      setCreating(false);
    }
  };

  const runAction = async (id: string, endpoint: string) => {
    try {
      await request.post(`/waves/${id}/${endpoint}`);
      message.success('操作成功');
      actionRef.current?.reload();
    } catch {
      // request.ts interceptor already surfaces the error message
    }
  };

  const openPickList = async (id: string) => {
    setPickOpen(true);
    setPickLoading(true);
    setPickData(null);
    try {
      const res: any = await request.get(`/waves/${id}/pick-list`);
      setPickData(res?.data ?? null);
    } catch {
      setPickData(null);
    } finally {
      setPickLoading(false);
    }
  };

  const columns: ProColumns<WaveRow>[] = [
    { title: '波次号', dataIndex: 'waveNo', copyable: true, width: 180 },
    {
      title: '拣货策略',
      dataIndex: 'strategy',
      width: 120,
      valueEnum: {
        PICK_AND_PASS: { text: '摘果' },
        BATCH_SOW: { text: '播种' },
      },
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 120,
      valueEnum: {
        PENDING:   { text: '待发放', status: 'Default' },
        RELEASED:  { text: '已发放', status: 'Processing' },
        COMPLETED: { text: '已完成', status: 'Success' },
        CANCELLED: { text: '已取消', status: 'Default' },
      },
    },
    { title: '订单数', dataIndex: 'orderCount', width: 90, search: false },
    { title: '创建时间', dataIndex: 'createdAt', valueType: 'dateTime', width: 160, search: false },
    {
      title: '操作',
      valueType: 'option',
      width: 220,
      render: (_, row) => {
        const actions = canManageWaves ? (ACTIONS[row.status] ?? []) : [];
        const nodes = actions.map((a) => (
          <Popconfirm
            key={a.key}
            title={`确认执行「${a.label}」？`}
            onConfirm={() => runAction(row.id, a.endpoint)}
            okText="确认"
            cancelText="取消"
          >
            <a className={a.danger ? 'text-red-500 hover:text-red-400 font-medium' : 'text-primary hover:text-primary-light font-medium'}>
              {a.label}
            </a>
          </Popconfirm>
        ));
        nodes.push(
          <a key="pick" className="text-secondary hover:text-blue-400" onClick={() => openPickList(row.id)}>
            查看拣货单
          </a>,
        );
        return nodes;
      },
    },
  ];

  const openAutoModal = async () => {
    autoForm.resetFields();
    autoForm.setFieldsValue({
      strategy: 'PICK_AND_PASS',
      orderShape: 'ALL',
      maxOrdersPerWave: 20,
    });
    setAutoPreview(null);
    setAutoOpen(true);
    try {
      const [whRes, carRes]: any = await Promise.all([
        request.get('/warehouses'),
        request.get('/outbound-orders/carriers'),
      ]);
      setWarehouses((whRes?.data ?? []).filter((w: any) => w.isActive !== false));
      setAutoCarriers(carRes?.data ?? []);
    } catch {
      // handled by interceptor
    }
  };

  const runAutoWave = async (dryRun: boolean) => {
    try {
      const vals = await autoForm.validateFields();
      setAutoLoading(true);
      const res: any = await request.post('/waves/auto-create', {
        warehouseId: vals.warehouseId,
        strategy: vals.strategy,
        carrier: vals.carrier || undefined,
        orderShape: vals.orderShape || 'ALL',
        cutoffBefore: vals.cutoffBefore ? vals.cutoffBefore.toISOString() : undefined,
        maxOrdersPerWave: Number(vals.maxOrdersPerWave ?? 20),
        dryRun,
      });
      if (dryRun) {
        setAutoPreview(res?.data ?? null);
      } else {
        const count = res?.data?.waveCount ?? 0;
        const orders = res?.data?.matchedCount ?? 0;
        message.success(`已按规则生成 ${count} 个波次（共编入 ${orders} 张出库单）`);
        setAutoOpen(false);
        setAutoPreview(null);
        actionRef.current?.reload();
      }
    } catch (err: any) {
      if (err?.errorFields) return;
    } finally {
      setAutoLoading(false);
    }
  };

  const renderPickList = () => {
    if (pickLoading) return <Spin />;
    if (!pickData) return <Empty description="暂无拣货数据" />;

    // 播种: aggregated by (sku, location), sorted by Location.pickSeq.
    if (pickData.strategy === 'BATCH_SOW') {
      return (
        <Table<{ sku: string; productName: string; locationCode: string; pickSeq?: number | null; totalQty: number; sow: SowEntry[] }>
          rowKey={(r) => `${r.sku}@@${r.locationCode}`}
          dataSource={pickData.lines ?? []}
          pagination={false}
          size="small"
          columns={[
            { title: '拣货顺序', dataIndex: 'pickSeq', width: 85, render: (v) => v ?? '—' },
            { title: '库位', dataIndex: 'locationCode' },
            { title: 'SKU', dataIndex: 'sku' },
            { title: '品名', dataIndex: 'productName' },
            { title: '合计拣货', dataIndex: 'totalQty' },
          ]}
          expandable={{
            expandedRowRender: (line) => (
              <div className="flex gap-3 flex-wrap text-xs text-wms-ink-secondary">
                {line.sow.map((s) => (
                  <Tag key={s.orderNo} className="wms-mono">{s.orderNo}: {s.qty}</Tag>
                ))}
              </div>
            ),
          }}
        />
      );
    }

    // 摘果: one small table per order, each sorted by Location.pickSeq.
    return (
      <div className="flex flex-col gap-4">
        {(pickData.orders ?? []).map((g) => (
          <div key={g.orderNo}>
            <div className="font-medium mb-2">{g.orderNo}</div>
            <Table<PickLine>
              rowKey={(r) => `${r.sku}@@${r.locationCode}`}
              dataSource={g.lines}
              pagination={false}
              size="small"
              columns={[
                { title: '拣货顺序', dataIndex: 'pickSeq', width: 85, render: (v) => v ?? '—' },
                { title: '库位', dataIndex: 'locationCode' },
                { title: 'SKU', dataIndex: 'sku' },
                { title: '品名', dataIndex: 'productName' },
                { title: '数量', dataIndex: 'qty' },
              ]}
            />
          </div>
        ))}
      </div>
    );
  };

  const filteredOrders = selectedWarehouseId
    ? allocatedOrders.filter((o) => o.warehouseId === selectedWarehouseId)
    : [];

  return (
    <PageContainer header={{ title: '波次管理', subTitle: '将已分配出库单编入波次，发放批量拣货（摘果 / 播种）' }}>
      <ProTable<WaveRow>
        columns={columns}
        actionRef={actionRef}
        cardBordered
        request={fetchWaves}
        rowKey="id"
        search={{ labelWidth: 'auto', collapsed: false }}
        pagination={{ pageSize: 10, showSizeChanger: true }}
        dateFormatter="string"
        headerTitle="波次列表"
        toolBarRender={() =>
          canManageWaves
            ? [
                <Button key="auto" icon={<ThunderboltOutlined />} onClick={openAutoModal}>
                  按规则自动组波
                </Button>,
                <Button key="create" type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>
                  新建波次
                </Button>,
              ]
            : []
        }
      />

      <Modal
        title="新建波次"
        open={createOpen}
        onOk={submitCreate}
        onCancel={() => setCreateOpen(false)}
        confirmLoading={creating}
        okText="创建波次"
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item name="warehouseId" label="仓库" rules={[{ required: true, message: '请选择仓库' }]}>
            <Select
              placeholder="选择仓库"
              onChange={() => form.setFieldValue('orderIds', [])}
              options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
            />
          </Form.Item>
          <Form.Item name="strategy" label="拣货策略" rules={[{ required: true, message: '请选择拣货策略' }]}>
            <Select
              options={[
                { value: 'PICK_AND_PASS', label: '摘果（PICK_AND_PASS）' },
                { value: 'BATCH_SOW', label: '播种（BATCH_SOW）' },
              ]}
            />
          </Form.Item>
          <Form.Item name="orderIds" label="选择已分配（ALLOCATED）出库单" rules={[{ required: true, message: '请至少选择 1 张出库单' }]}>
            <Select
              mode="multiple"
              placeholder={selectedWarehouseId ? (filteredOrders.length ? '选择出库单' : '该仓库暂无待编波的已分配订单') : '请先选择仓库'}
              disabled={!selectedWarehouseId}
              options={filteredOrders.map((o) => ({
                value: o.id,
                label: `${o.orderNo} · ${o.customerName} (${o.totalItems} 件)`,
              }))}
            />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="按规则自动组波"
        open={autoOpen}
        onCancel={() => setAutoOpen(false)}
        width={720}
        footer={[
          <Button key="cancel" onClick={() => setAutoOpen(false)}>取消</Button>,
          <Button key="preview" loading={autoLoading} onClick={() => runAutoWave(true)}>预览分组</Button>,
          <Button key="run" type="primary" loading={autoLoading} onClick={() => runAutoWave(false)}>确认生成波次</Button>,
        ]}
        destroyOnHidden
      >
        <Form form={autoForm} layout="vertical">
          <Space style={{ width: '100%' }} size={12} wrap>
            <Form.Item name="warehouseId" label="仓库" rules={[{ required: true, message: '请选择仓库' }]} style={{ width: 210 }}>
              <Select
                placeholder="选择仓库"
                options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
              />
            </Form.Item>
            <Form.Item name="strategy" label="拣货策略" rules={[{ required: true }]} style={{ width: 190 }}>
              <Select
                options={[
                  { value: 'PICK_AND_PASS', label: '摘果（PICK_AND_PASS）' },
                  { value: 'BATCH_SOW', label: '播种（BATCH_SOW）' },
                ]}
              />
            </Form.Item>
            <Form.Item name="orderShape" label="单品结构" style={{ width: 190 }}>
              <Select
                options={[
                  { value: 'ALL', label: '全部（不限）' },
                  { value: 'SINGLE_ITEM', label: '仅单品单件' },
                  { value: 'MULTI_ITEM', label: '多品 / 多件' },
                ]}
              />
            </Form.Item>
          </Space>
          <Space style={{ width: '100%' }} size={12} wrap>
            <Form.Item name="carrier" label="承运商（选填）" style={{ width: 210 }}>
              <Select allowClear showSearch placeholder="全部承运商" options={autoCarriers.map((c) => ({ value: c, label: c }))} />
            </Form.Item>
            <Form.Item name="cutoffBefore" label="截单时间上限（选填）" style={{ width: 220 }}>
              <DatePicker showTime style={{ width: '100%' }} placeholder="提交时间不晚于" />
            </Form.Item>
            <Form.Item name="maxOrdersPerWave" label="每波最大单数" style={{ width: 150 }}>
              <InputNumber min={1} max={200} precision={0} style={{ width: '100%' }} />
            </Form.Item>
          </Space>
        </Form>
        {autoPreview && (
          <div className="mt-3 border-t pt-3">
            <div className="mb-2 text-sm font-medium">
              匹配 {autoPreview.matchedCount} 张待编波订单，预计拆分为 {autoPreview.waveCount} 个波次：
            </div>
            {(autoPreview.chunks ?? []).length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无符合条件订单" />
            ) : (
              <Table
                rowKey="batchIndex"
                size="small"
                pagination={false}
                dataSource={autoPreview.chunks}
                columns={[
                  { title: '波次批次', render: (_: any, r: any) => `第 ${r.batchIndex} 波`, width: 90 },
                  { title: '订单数', dataIndex: 'orderCount', width: 80 },
                  {
                    title: '包含订单',
                    render: (_: any, r: any) => (
                      <Space size={[4, 4]} wrap>
                        {(r.orders ?? []).map((o: any) => (
                          <Tag key={o.id}>{o.orderNo} ({o.totalItems}件)</Tag>
                        ))}
                      </Space>
                    ),
                  },
                ]}
              />
            )}
          </div>
        )}
      </Modal>

      <Drawer
        title={pickData ? `拣货单 ${pickData.waveNo} · ${pickData.strategy === 'BATCH_SOW' ? '播种' : '摘果'}` : '拣货单'}
        width={680}
        open={pickOpen}
        onClose={() => setPickOpen(false)}
      >
        {pickData && (
          <Tag color="blue" className="mb-3">
            {pickData.strategy === 'BATCH_SOW' ? '播种：按 SKU+库位 合并拣货，再分播至各订单' : '摘果：按订单逐单拣货'}
          </Tag>
        )}
        {renderPickList()}
      </Drawer>
    </PageContainer>
  );
};

export default WaveList;
