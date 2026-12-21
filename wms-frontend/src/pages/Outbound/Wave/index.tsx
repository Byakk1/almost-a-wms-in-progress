import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  DatePicker,
  Drawer,
  Empty,
  Form,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Spin,
  Table,
  Tag,
} from 'antd';
import { ThunderboltOutlined, ScheduleOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import WaveTemplateDrawer from './WaveTemplateDrawer';
import request from '../../../utils/request';
import { useCan, useRole } from '../../../router/permissions';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  V4PageHeader,
  V4Card,
  V4FilterBar,
  V4DataTable,
  V4ExportButton,
  V4StatusPill,
  IconPlus,
  type V4Column,
  type V4Tone,
} from '../../../components/v4';

type WaveStatus = 'PENDING' | 'RELEASED' | 'COMPLETED' | 'CANCELLED';

interface WaveRow {
  id: string;
  waveNo: string;
  strategy: 'PICK_AND_PASS' | 'BATCH_SOW';
  status: WaveStatus;
  orderCount: number;
  createdAt: string;
}

interface WarehouseOpt {
  id: string;
  code: string;
  name: string;
}

interface AllocatedOrderOpt {
  id: string;
  orderNo: string;
  warehouseId: string;
  customerName: string;
  totalItems: number;
}

interface PickLine {
  sku: string;
  productName: string;
  locationCode: string;
  pickSeq?: number | null;
  qty: number;
}

interface SowEntry {
  orderNo: string;
  qty: number;
}

interface PickListData {
  waveNo: string;
  strategy: 'PICK_AND_PASS' | 'BATCH_SOW';
  orders?: Array<{ orderNo: string; lines: PickLine[] }>;
  lines?: Array<{
    sku: string;
    productName: string;
    locationCode: string;
    pickSeq?: number | null;
    totalQty: number;
    sow: SowEntry[];
  }>;
}

const ACTIONS: Partial<
  Record<WaveStatus, Array<{ key: string; en: string; zh: string; endpoint: string; danger?: boolean }>>
> = {
  PENDING: [
    { key: 'release', en: 'Release', zh: '发放拣货', endpoint: 'release' },
    { key: 'cancel', en: 'Cancel', zh: '取消', endpoint: 'cancel', danger: true },
  ],
  RELEASED: [{ key: 'complete', en: 'Complete Wave', zh: '完成波次', endpoint: 'complete' }],
};

const STATUS_META: Record<WaveStatus, { en: string; zh: string; tone: V4Tone }> = {
  PENDING: { en: 'Pending', zh: '待发放', tone: 'neutral' },
  RELEASED: { en: 'Released', zh: '已发放', tone: 'primary' },
  COMPLETED: { en: 'Completed', zh: '已完成', tone: 'green' },
  CANCELLED: { en: 'Cancelled', zh: '已取消', tone: 'red' },
};

const fmtDate = (v?: string | null) => (v ? v.replace('T', ' ').slice(0, 19) : '—');

const WaveList: React.FC = () => {
  const { tr } = useI18n();
  const navigate = useNavigate();
  const canManageWaves = useCan('wave.manage');
  const role = useRole();

  const [rows, setRows] = useState<WaveRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);

  const [waveNo, setWaveNo] = useState('');
  const [strategyFilter, setStrategyFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const [pickOpen, setPickOpen] = useState(false);
  const [pickWaveId, setPickWaveId] = useState<string | null>(null);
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
  const [tplDrawerOpen, setTplDrawerOpen] = useState(false);

  const openTplDrawer = async () => {
    setTplDrawerOpen(true);
    if (warehouses.length === 0) {
      try {
        const res: any = await request.get('/warehouses');
        setWarehouses(Array.isArray(res?.data) ? res.data : []);
      } catch {
        // handled by interceptor
      }
    }
  };

  const fetchWaves = useCallback(
    async (
      nextPage = page,
      nextPageSize = pageSize,
      filters?: { waveNo?: string; strategy?: string; status?: string },
    ) => {
      const f = filters ?? { waveNo, strategy: strategyFilter, status: statusFilter };
      setLoading(true);
      try {
        const res: any = await request.get('/waves', {
          params: {
            page: nextPage,
            pageSize: nextPageSize,
            waveNo: f.waveNo?.trim() || undefined,
            strategy: f.strategy || undefined,
            status: f.status || undefined,
          },
        });
        const list: WaveRow[] = res?.data ?? [];
        setRows(list);
        setTotal(res?.pagination?.total ?? list.length);
      } catch {
        // request interceptor surfaces errors
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, waveNo, strategyFilter, statusFilter],
  );

  useEffect(() => {
    fetchWaves(page, pageSize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, strategyFilter, statusFilter]);

  const handleSearch = () => {
    setPage(1);
    fetchWaves(1, pageSize);
  };

  const handleReset = () => {
    setWaveNo('');
    setStrategyFilter('');
    setStatusFilter('');
    setPage(1);
    fetchWaves(1, pageSize, { waveNo: '', strategy: '', status: '' });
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
      message.success(tr('Wave created', '波次创建成功'));
      setCreateOpen(false);
      form.resetFields();
      fetchWaves();
    } catch (err: any) {
      if (err?.errorFields) return;
    } finally {
      setCreating(false);
    }
  };

  const runAction = async (id: string, endpoint: string) => {
    try {
      await request.post(`/waves/${id}/${endpoint}`);
      message.success(tr('Action completed', '操作成功'));
      fetchWaves();
    } catch {
      // request.ts interceptor already surfaces the error message
    }
  };

  const openPickList = async (id: string) => {
    setPickWaveId(id);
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
        message.success(
          tr(
            `Generated ${count} wave(s) covering ${orders} outbound order(s)`,
            `已按规则生成 ${count} 个波次（共编入 ${orders} 张出库单）`,
          ),
        );
        setAutoOpen(false);
        setAutoPreview(null);
        fetchWaves();
      }
    } catch (err: any) {
      if (err?.errorFields) return;
    } finally {
      setAutoLoading(false);
    }
  };

  const columns: V4Column<WaveRow>[] = [
    {
      key: 'waveNo',
      title: tr('Wave No', '波次号'),
      dataIndex: 'waveNo',
      width: 190,
      sortable: true,
      mono: true,
      render: (row) => (
        <button
          type="button"
          onClick={() => openPickList(row.id)}
          className="border-0 bg-transparent p-0 v4-mono font-semibold text-v4-heading hover:text-v4-primary cursor-pointer"
        >
          {row.waveNo}
        </button>
      ),
    },
    {
      key: 'strategy',
      title: tr('Picking Strategy', '拣货策略'),
      dataIndex: 'strategy',
      width: 150,
      render: (row) => (
        <V4StatusPill
          showDot={false}
          tone={row.strategy === 'BATCH_SOW' ? 'chart2' : 'neutral'}
          label={
            row.strategy === 'BATCH_SOW'
              ? tr('Batch Sow', '播种')
              : tr('Pick & Pass', '摘果')
          }
        />
      ),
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
      key: 'orderCount',
      title: tr('Orders', '订单数'),
      dataIndex: 'orderCount',
      width: 95,
      align: 'right',
      sortable: true,
      mono: true,
    },
    {
      key: 'createdAt',
      title: tr('Created', '创建时间'),
      dataIndex: 'createdAt',
      width: 165,
      sortable: true,
      mono: true,
      render: (row) => <span className="v4-mono text-[12px] text-v4-muted">{fmtDate(row.createdAt)}</span>,
    },
    {
      key: 'ops',
      title: tr('Action', '操作'),
      width: 240,
      render: (row) => {
        const actions = canManageWaves ? (ACTIONS[row.status] ?? []) : [];
        return (
          <div className="flex flex-wrap items-center gap-2.5">
            {actions.map((a) => (
              <Popconfirm
                key={a.key}
                title={tr(`Confirm "${a.en}"?`, `确认执行「${a.zh}」？`)}
                onConfirm={() => runAction(row.id, a.endpoint)}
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
            ))}
            <button
              type="button"
              onClick={() => openPickList(row.id)}
              className="border-0 bg-transparent p-0 text-[12px] font-medium text-v4-muted hover:text-v4-primary cursor-pointer"
            >
              {tr('Pick List', '查看拣货单')}
            </button>
          </div>
        );
      },
    },
  ];

  const renderPickList = () => {
    if (pickLoading) {
      return (
        <div className="py-12 text-center">
          <Spin />
        </div>
      );
    }
    if (!pickData) return <Empty description={tr('No pick list data', '暂无拣货数据')} />;

    if (pickData.strategy === 'BATCH_SOW') {
      return (
        <Table<{
          sku: string;
          productName: string;
          locationCode: string;
          pickSeq?: number | null;
          totalQty: number;
          sow: SowEntry[];
        }>
          rowKey={(r) => `${r.sku}@@${r.locationCode}`}
          dataSource={pickData.lines ?? []}
          pagination={false}
          size="small"
          columns={[
            { title: tr('Seq', '拣货顺序'), dataIndex: 'pickSeq', width: 85, render: (v) => v ?? '—' },
            { title: tr('Bin', '库位'), dataIndex: 'locationCode', render: (v) => <span className="v4-mono">{v}</span> },
            { title: 'SKU', dataIndex: 'sku', render: (v) => <span className="v4-mono font-semibold">{v}</span> },
            { title: tr('Product', '品名'), dataIndex: 'productName' },
            { title: tr('Total Qty', '合计拣货'), dataIndex: 'totalQty', render: (v) => <span className="v4-mono font-semibold">{v}</span> },
          ]}
          expandable={{
            expandedRowRender: (line) => (
              <div className="flex gap-2 flex-wrap text-[12px] text-v4-muted">
                {line.sow.map((s) => (
                  <Tag key={s.orderNo} className="v4-mono">
                    {s.orderNo}: {s.qty}
                  </Tag>
                ))}
              </div>
            ),
          }}
        />
      );
    }

    return (
      <div className="flex flex-col gap-4">
        {(pickData.orders ?? []).map((g) => (
          <div key={g.orderNo}>
            <div className="v4-mono font-semibold text-v4-heading mb-2">{g.orderNo}</div>
            <Table<PickLine>
              rowKey={(r) => `${r.sku}@@${r.locationCode}`}
              dataSource={g.lines}
              pagination={false}
              size="small"
              columns={[
                { title: tr('Seq', '拣货顺序'), dataIndex: 'pickSeq', width: 85, render: (v) => v ?? '—' },
                { title: tr('Bin', '库位'), dataIndex: 'locationCode', render: (v) => <span className="v4-mono">{v}</span> },
                { title: 'SKU', dataIndex: 'sku', render: (v) => <span className="v4-mono font-semibold">{v}</span> },
                { title: tr('Product', '品名'), dataIndex: 'productName' },
                { title: tr('Qty', '数量'), dataIndex: 'qty', render: (v) => <span className="v4-mono font-semibold">{v}</span> },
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
    <div className="flex flex-col gap-5">
      <V4PageHeader
        title={tr('Wave Management', '波次管理')}
        subtitle={tr(
          'Group allocated outbound orders into picking waves (Pick & Pass / Batch Sow)',
          '将已分配出库单编入波次，发放批量拣货（摘果 / 播种）',
        )}
        badge={<V4StatusPill label={`${total} ${tr('waves', '个波次')}`} tone="primary" showDot={false} />}
        extra={
          canManageWaves && (
            <>
              <button
                type="button"
                onClick={() => navigate('/floor/sort-wall')}
                className="v4-btn-ghost"
              >
                <span>{tr('Sort Wall (S8)', '二次分拣播种墙 (S8)')}</span>
              </button>
              <button type="button" onClick={openAutoModal} className="v4-btn-ghost">
                <ThunderboltOutlined />
                <span>{tr('Auto-Wave Rules', '按规则自动组波')}</span>
              </button>
              <button type="button" onClick={openTplDrawer} className="v4-btn-ghost">
                <ScheduleOutlined />
                <span>{tr('Wave Templates', '定时波次模板')}</span>
              </button>
              <button type="button" onClick={openCreateModal} className="v4-btn-primary">
                <IconPlus size={15} />
                <span>{tr('New Wave', '新建波次')}</span>
              </button>
            </>
          )
        }
      />

      <V4Card title={tr('Wave Queue', '波次列表')}>
        <V4FilterBar
          className="mb-4"
          searchValue={waveNo}
          onSearchChange={setWaveNo}
          onSearchSubmit={handleSearch}
          searchPlaceholder={tr('Wave No...', '搜索波次号…')}
          loading={loading}
          onRefresh={() => fetchWaves()}
          onReset={handleReset}
          filters={
            <>
              <select
                aria-label={tr('Strategy filter', '策略筛选')}
                value={strategyFilter}
                onChange={(e) => {
                  setStrategyFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select"
              >
                <option value="">{tr('All Strategies', '全部策略')}</option>
                <option value="PICK_AND_PASS">{tr('Pick & Pass', '摘果')}</option>
                <option value="BATCH_SOW">{tr('Batch Sow', '播种')}</option>
              </select>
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
                {(Object.keys(STATUS_META) as WaveStatus[]).map((st) => (
                  <option key={st} value={st}>
                    {tr(STATUS_META[st].en, STATUS_META[st].zh)}
                  </option>
                ))}
              </select>
            </>
          }
        />

        <V4DataTable<WaveRow>
          columns={columns}
          dataSource={rows}
          rowKey="id"
          loading={loading}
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

      <Modal
        title={tr('New Picking Wave', '新建波次')}
        open={createOpen}
        onOk={submitCreate}
        onCancel={() => setCreateOpen(false)}
        confirmLoading={creating}
        okText={tr('Create Wave', '创建波次')}
        cancelText={tr('Cancel', '取消')}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="warehouseId"
            label={tr('Warehouse', '仓库')}
            rules={[{ required: true, message: tr('Please select a warehouse', '请选择仓库') }]}
          >
            <Select
              placeholder={tr('Select warehouse', '选择仓库')}
              onChange={() => form.setFieldValue('orderIds', [])}
              options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
            />
          </Form.Item>
          <Form.Item
            name="strategy"
            label={tr('Picking Strategy', '拣货策略')}
            rules={[{ required: true, message: tr('Please select a strategy', '请选择拣货策略') }]}
          >
            <Select
              options={[
                { value: 'PICK_AND_PASS', label: tr('Pick & Pass (PICK_AND_PASS)', '摘果（PICK_AND_PASS）') },
                { value: 'BATCH_SOW', label: tr('Batch Sow (BATCH_SOW)', '播种（BATCH_SOW）') },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="orderIds"
            label={tr('Allocated Outbound Orders', '选择已分配（ALLOCATED）出库单')}
            rules={[{ required: true, message: tr('Select at least 1 outbound order', '请至少选择 1 张出库单') }]}
          >
            <Select
              mode="multiple"
              placeholder={
                selectedWarehouseId
                  ? filteredOrders.length
                    ? tr('Select outbound orders', '选择出库单')
                    : tr('No allocated orders available in this warehouse', '该仓库暂无待编波的已分配订单')
                  : tr('Select a warehouse first', '请先选择仓库')
              }
              disabled={!selectedWarehouseId}
              options={filteredOrders.map((o) => ({
                value: o.id,
                label: `${o.orderNo} · ${o.customerName} (${o.totalItems} ${tr('pcs', '件')})`,
              }))}
            />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={tr('Auto-Generate Waves by Rules', '按规则自动组波')}
        open={autoOpen}
        onCancel={() => setAutoOpen(false)}
        width={720}
        footer={[
          <Button key="cancel" onClick={() => setAutoOpen(false)}>
            {tr('Cancel', '取消')}
          </Button>,
          <Button key="preview" loading={autoLoading} onClick={() => runAutoWave(true)}>
            {tr('Preview Groups', '预览分组')}
          </Button>,
          <Button key="run" type="primary" loading={autoLoading} onClick={() => runAutoWave(false)}>
            {tr('Generate Waves', '确认生成波次')}
          </Button>,
        ]}
        destroyOnHidden
      >
        <Form form={autoForm} layout="vertical">
          <Space style={{ width: '100%' }} size={12} wrap>
            <Form.Item
              name="warehouseId"
              label={tr('Warehouse', '仓库')}
              rules={[{ required: true, message: tr('Please select a warehouse', '请选择仓库') }]}
              style={{ width: 210 }}
            >
              <Select
                placeholder={tr('Select warehouse', '选择仓库')}
                options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
              />
            </Form.Item>
            <Form.Item
              name="strategy"
              label={tr('Strategy', '拣货策略')}
              rules={[{ required: true }]}
              style={{ width: 190 }}
            >
              <Select
                options={[
                  { value: 'PICK_AND_PASS', label: tr('Pick & Pass', '摘果（PICK_AND_PASS）') },
                  { value: 'BATCH_SOW', label: tr('Batch Sow', '播种（BATCH_SOW）') },
                ]}
              />
            </Form.Item>
            <Form.Item name="orderShape" label={tr('Order Profile', '单品结构')} style={{ width: 190 }}>
              <Select
                options={[
                  { value: 'ALL', label: tr('All Orders', '全部（不限）') },
                  { value: 'SINGLE_ITEM', label: tr('Single-SKU Single-Unit', '仅单品单件') },
                  { value: 'MULTI_ITEM', label: tr('Multi-SKU / Multi-Unit', '多品 / 多件') },
                ]}
              />
            </Form.Item>
          </Space>
          <Space style={{ width: '100%' }} size={12} wrap>
            <Form.Item name="carrier" label={tr('Carrier (Optional)', '承运商（选填）')} style={{ width: 210 }}>
              <Select
                allowClear
                showSearch
                placeholder={tr('All carriers', '全部承运商')}
                options={autoCarriers.map((c) => ({ value: c, label: c }))}
              />
            </Form.Item>
            <Form.Item
              name="cutoffBefore"
              label={tr('Cutoff Time (Optional)', '截单时间上限（选填）')}
              style={{ width: 220 }}
            >
              <DatePicker showTime style={{ width: '100%' }} placeholder={tr('Submitted before', '提交时间不晚于')} />
            </Form.Item>
            <Form.Item name="maxOrdersPerWave" label={tr('Max Orders / Wave', '每波最大单数')} style={{ width: 150 }}>
              <InputNumber min={1} max={200} precision={0} style={{ width: '100%' }} />
            </Form.Item>
          </Space>
        </Form>
        {autoPreview && (
          <div className="mt-3 border-t border-v4-border pt-3">
            <div className="mb-2 text-[13px] font-semibold text-v4-heading">
              {tr(
                `Matched ${autoPreview.matchedCount} order(s) → ${autoPreview.waveCount} wave(s):`,
                `匹配 ${autoPreview.matchedCount} 张待编波订单，预计拆分为 ${autoPreview.waveCount} 个波次：`,
              )}
            </div>
            {(autoPreview.chunks ?? []).length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tr('No matching orders', '暂无符合条件订单')} />
            ) : (
              <Table
                rowKey="batchIndex"
                size="small"
                pagination={false}
                dataSource={autoPreview.chunks}
                columns={[
                  {
                    title: tr('Batch', '波次批次'),
                    render: (_: any, r: any) => tr(`Wave #${r.batchIndex}`, `第 ${r.batchIndex} 波`),
                    width: 95,
                  },
                  { title: tr('Orders', '订单数'), dataIndex: 'orderCount', width: 80 },
                  {
                    title: tr('Included Orders', '包含订单'),
                    render: (_: any, r: any) => (
                      <Space size={[4, 4]} wrap>
                        {(r.orders ?? []).map((o: any) => (
                          <Tag key={o.id} className="v4-mono">
                            {o.orderNo} ({o.totalItems})
                          </Tag>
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
        title={
          pickData
            ? `${tr('Pick List', '拣货单')} ${pickData.waveNo} · ${
                pickData.strategy === 'BATCH_SOW' ? tr('Batch Sow', '播种') : tr('Pick & Pass', '摘果')
              }`
            : tr('Pick List', '拣货单')
        }
        width={680}
        open={pickOpen}
        onClose={() => setPickOpen(false)}
        extra={
          pickWaveId && role !== 'FINANCE' ? (
            <V4ExportButton
              entityType="ORDER_LABEL_BATCH"
              supportedFormats={['PDF', 'ZIP']}
              defaultFormat="PDF"
              filters={{ waveId: pickWaveId }}
              label={tr('Export Wave Labels', '导出本波次面单')}
            />
          ) : null
        }
      >
        {pickData && (
          <div className="mb-3">
            <V4StatusPill
              tone="primary"
              showDot={false}
              label={
                pickData.strategy === 'BATCH_SOW'
                  ? tr(
                      'Batch Sow: consolidate by SKU + Bin, then sort into individual orders',
                      '播种：按 SKU+库位 合并拣货，再分播至各订单',
                    )
                  : tr('Pick & Pass: pick order by order sequentially', '摘果：按订单逐单拣货')
              }
            />
          </div>
        )}
        {renderPickList()}
      </Drawer>

      <WaveTemplateDrawer
        open={tplDrawerOpen}
        onClose={() => setTplDrawerOpen(false)}
        warehouses={warehouses}
        onWaveCreated={() => void fetchWaves()}
      />
    </div>
  );
};

export default WaveList;
