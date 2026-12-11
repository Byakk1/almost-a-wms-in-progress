import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Descriptions,
  Drawer,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
} from 'antd';
import {
  CheckOutlined,
  DeleteOutlined,
  EyeOutlined,
  PrinterOutlined,
  SendOutlined,
} from '@ant-design/icons';
import request, { isStaleError } from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  V4PageHeader,
  V4Card,
  V4FilterBar,
  V4DataTable,
  V4StatusPill,
  V4KpiCard,
  IconTransit,
  IconOutbound,
  IconWarehouse,
  IconPlus,
  type V4Column,
  type V4Tone,
} from '../../../components/v4';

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

const STATUS_META: Record<ManifestStatus, { en: string; zh: string; tone: V4Tone }> = {
  DRAFT: { en: 'Draft', zh: '草稿', tone: 'neutral' },
  READY: { en: 'Ready', zh: '待交接', tone: 'amber' },
  HANDED_OVER: { en: 'Handed Over', zh: '已交接', tone: 'green' },
  CANCELLED: { en: 'Cancelled', zh: '已取消', tone: 'red' },
};

const fmtDate = (v?: string | null) => (v ? v.replace('T', ' ').slice(0, 19) : '—');

const ShipmentMain: React.FC = () => {
  const { tr } = useI18n();
  const canManage = useCan('shipment.manage');
  const canCancel = useCan('shipment.cancel');

  const [rows, setRows] = useState<ManifestRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [total, setTotal] = useState(0);

  const [manifestNoFilter, setManifestNoFilter] = useState('');
  const [carrierFilter, setCarrierFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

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

  const fetchShipments = useCallback(
    async (
      nextPage = page,
      nextPageSize = pageSize,
      filters?: { manifestNo?: string; carrier?: string; status?: string },
    ) => {
      const f = filters ?? { manifestNo: manifestNoFilter, carrier: carrierFilter, status: statusFilter };
      setLoading(true);
      try {
        const res: any = await request.get('/shipments', {
          params: {
            page: nextPage,
            pageSize: nextPageSize,
            status: f.status || undefined,
            carrier: f.carrier?.trim() || undefined,
            keyword: f.manifestNo?.trim() || undefined,
          },
        });
        if (res?.summary) setSummary(res.summary);
        const list: ManifestRow[] = res?.data ?? [];
        setRows(list);
        setTotal(res?.pagination?.total ?? list.length);
      } catch {
        // handled by interceptor
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, manifestNoFilter, carrierFilter, statusFilter],
  );

  useEffect(() => {
    fetchShipments(page, pageSize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, statusFilter]);

  const reload = () => fetchShipments(page, pageSize);

  const handleSearch = () => {
    setPage(1);
    fetchShipments(1, pageSize);
  };

  const handleReset = () => {
    setManifestNoFilter('');
    setCarrierFilter('');
    setStatusFilter('');
    setPage(1);
    fetchShipments(1, pageSize, { manifestNo: '', carrier: '', status: '' });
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
      message.success(tr('Carrier manifest created', '承运商交接单已创建'));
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
      message.success(tr(`Added ${scanCode.trim()}`, `已加入 ${scanCode.trim()}`));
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
      message.success(tr('Removed from manifest', '已从交接单移除'));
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
      message.success(tr('Manifest sealed and ready for driver handover', '交接单已封批，等待司机交接'));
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
      message.success(
        tr(
          `Manifest ${handoverTarget.manifestNo} handed over`,
          `交接单 ${handoverTarget.manifestNo} 已完成司机签收`,
        ),
      );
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
      message.success(tr('Manifest cancelled', '交接单已取消'));
      if (detailOpen && detailData?.id === id) await openDetail(id);
      reload();
    } catch (err) {
      if (isStaleError(err)) reload();
    }
  };

  const columns: V4Column<ManifestRow>[] = [
    {
      key: 'manifestNo',
      title: tr('Manifest No', '交接单号'),
      dataIndex: 'manifestNo',
      width: 175,
      sortable: true,
      mono: true,
      render: (r) => (
        <button
          type="button"
          onClick={() => openDetail(r.id)}
          className="border-0 bg-transparent p-0 v4-mono font-semibold text-v4-heading hover:text-v4-primary cursor-pointer"
        >
          {r.manifestNo}
        </button>
      ),
    },
    {
      key: 'warehouseCode',
      title: tr('Warehouse', '仓库'),
      width: 100,
      render: (r) => <span className="v4-mono text-v4-ink">{r.warehouseCode || '—'}</span>,
    },
    {
      key: 'carrier',
      title: tr('Carrier', '承运商'),
      dataIndex: 'carrier',
      width: 130,
      sortable: true,
      render: (r) => <span className="font-medium text-v4-ink">{r.carrier}</span>,
    },
    {
      key: 'batchLabel',
      title: tr('Batch', '批次'),
      width: 110,
      render: (r) => <span className="text-v4-muted">{r.batchLabel || '—'}</span>,
    },
    {
      key: 'orderCount',
      title: tr('Orders', '订单数'),
      dataIndex: 'orderCount',
      width: 85,
      align: 'right',
      mono: true,
    },
    {
      key: 'boxCount',
      title: tr('Boxes', '箱数'),
      dataIndex: 'boxCount',
      width: 75,
      align: 'right',
      mono: true,
    },
    {
      key: 'totalWeightKg',
      title: tr('Weight (kg)', '总重(kg)'),
      width: 110,
      align: 'right',
      mono: true,
      render: (r) => `${Number(r.totalWeightKg).toFixed(3)} kg`,
    },
    {
      key: 'driver',
      title: tr('Driver / Plate', '司机/车牌'),
      width: 150,
      render: (r) => (
        <span className="text-v4-ink">
          {r.driverName ? `${r.driverName}${r.vehicleNo ? ` (${r.vehicleNo})` : ''}` : '—'}
        </span>
      ),
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      dataIndex: 'status',
      width: 120,
      sortable: true,
      render: (r) => {
        const meta = STATUS_META[r.status] ?? { en: r.status, zh: r.status, tone: 'neutral' as V4Tone };
        return <V4StatusPill label={tr(meta.en, meta.zh)} tone={meta.tone} />;
      },
    },
    {
      key: 'handedOverAt',
      title: tr('Handed Over', '交接时间'),
      width: 155,
      mono: true,
      render: (r) => <span className="v4-mono text-[12px] text-v4-muted">{fmtDate(r.handedOverAt)}</span>,
    },
    {
      key: 'ops',
      title: tr('Action', '操作'),
      width: 240,
      render: (r) => (
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => openDetail(r.id)}
            className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-primary hover:underline cursor-pointer inline-flex items-center gap-1"
          >
            <EyeOutlined />
            <span>{tr('Details', '明细')}</span>
          </button>
          {canManage && r.status === 'DRAFT' && (
            <Popconfirm
              title={tr(
                `Seal manifest ${r.manifestNo}? Orders cannot be modified afterward.`,
                `封批交接单 ${r.manifestNo}？封批后不可再增删订单`,
              )}
              onConfirm={() => handleMarkReady(r.id)}
            >
              <button
                type="button"
                className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-primary hover:underline cursor-pointer inline-flex items-center gap-1"
              >
                <CheckOutlined />
                <span>{tr('Seal', '封批')}</span>
              </button>
            </Popconfirm>
          )}
          <button
            type="button"
            onClick={async () => {
              try {
                const res: any = await request.get(`/printing/manifests/${r.id}/scan-form`);
                const html = res?.data?.html;
                if (!html) return;
                const win = window.open('', '_blank', 'width=900,height=700');
                if (win) {
                  win.document.open();
                  win.document.write(html);
                  win.document.close();
                  win.focus();
                  setTimeout(() => win.print(), 200);
                }
              } catch {
                // handled by interceptor
              }
            }}
            className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-primary hover:underline cursor-pointer inline-flex items-center gap-1"
          >
            <PrinterOutlined />
            <span>{tr('Scan Form', '打印Scan Form')}</span>
          </button>
          {canManage && (r.status === 'DRAFT' || r.status === 'READY') && (
            <button
              type="button"
              onClick={() => {
                setHandoverTarget(r);
                handoverForm.resetFields();
              }}
              className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-primary hover:underline cursor-pointer inline-flex items-center gap-1"
            >
              <SendOutlined />
              <span>{tr('Handover', '交接签收')}</span>
            </button>
          )}
          {canCancel && (r.status === 'DRAFT' || r.status === 'READY') && (
            <Popconfirm
              title={tr(`Cancel manifest ${r.manifestNo}?`, `确认取消交接单 ${r.manifestNo}？`)}
              onConfirm={() => handleCancel(r.id)}
            >
              <button
                type="button"
                className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-red hover:underline cursor-pointer"
              >
                {tr('Cancel', '取消')}
              </button>
            </Popconfirm>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      <V4PageHeader
        title={tr('Carrier Manifests', '承运商交接单')}
        subtitle={tr(
          'Consolidate shipped parcels by carrier, print handover manifests, and record driver sign-off',
          '按承运商汇总已发运包裹，打印交接清单并记录司机/车牌签收',
        )}
        extra={
          canManage && (
            <button type="button" onClick={openCreate} className="v4-btn-primary">
              <IconPlus size={15} />
              <span>{tr('New Manifest', '新建交接单')}</span>
            </button>
          )
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <V4KpiCard
          icon={<IconTransit size={22} />}
          value={summary.pendingHandover}
          label={tr('Pending Handover', '待交接批次')}
          tone="amber"
        />
        <V4KpiCard
          icon={<IconTransit size={22} />}
          value={summary.todayHandedOver}
          label={tr('Handed Over Today', '今日已交接')}
          tone="green"
        />
        <V4KpiCard
          icon={<IconOutbound size={22} />}
          value={summary.todayOrders}
          label={tr("Today's Orders", '今日揽收单数')}
          tone="primary"
        />
        <V4KpiCard
          icon={<IconWarehouse size={22} />}
          value={`${summary.todayWeightKg} kg`}
          label={tr("Today's Weight", '今日总重量')}
          tone="chart2"
        />
      </div>

      <V4Card title={tr('Manifest List', '交接单列表')}>
        <V4FilterBar
          className="mb-4"
          searchValue={manifestNoFilter}
          onSearchChange={setManifestNoFilter}
          onSearchSubmit={handleSearch}
          searchPlaceholder={tr('Manifest No...', '搜索交接单号…')}
          loading={loading}
          onRefresh={reload}
          onReset={handleReset}
          filters={
            <>
              <input
                type="text"
                value={carrierFilter}
                onChange={(e) => setCarrierFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSearch();
                }}
                placeholder={tr('Carrier', '承运商')}
                className="v4-input w-[160px]"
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
                {(Object.keys(STATUS_META) as ManifestStatus[]).map((st) => (
                  <option key={st} value={st}>
                    {tr(STATUS_META[st].en, STATUS_META[st].zh)}
                  </option>
                ))}
              </select>
            </>
          }
        />

        <V4DataTable<ManifestRow>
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
        title={tr('New Carrier Manifest', '新建承运商交接单')}
        open={createOpen}
        onOk={submitCreate}
        confirmLoading={creating}
        onCancel={() => setCreateOpen(false)}
        okText={tr('Create Manifest', '创建交接单')}
        cancelText={tr('Cancel', '取消')}
        width={780}
        destroyOnHidden
      >
        <Form form={createForm} layout="vertical" preserve={false}>
          <Space style={{ width: '100%' }} size={12} wrap>
            <Form.Item
              name="warehouseId"
              label={tr('Warehouse', '发货仓库')}
              rules={[{ required: true, message: tr('Required', '请选择仓库') }]}
              style={{ width: 220 }}
            >
              <Select
                placeholder={tr('Select warehouse', '选择仓库')}
                options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
                onChange={(whId) => loadEligible(whId, createForm.getFieldValue('carrier'))}
              />
            </Form.Item>
            <Form.Item
              name="carrier"
              label={tr('Carrier', '承运商')}
              rules={[{ required: true, message: tr('Required', '请选择承运商') }]}
              style={{ width: 200 }}
            >
              <Select
                showSearch
                placeholder={tr('Select carrier', '选择承运商')}
                options={carriers.map((c) => ({ value: c, label: c }))}
                onChange={(car) => loadEligible(createForm.getFieldValue('warehouseId'), car)}
              />
            </Form.Item>
            <Form.Item name="batchLabel" label={tr('Batch Label (e.g. AM/PM)', '批次标签（如 早班/晚班）')} style={{ width: 190 }}>
              <Input placeholder={tr('Optional', '选填')} />
            </Form.Item>
          </Space>
          <div className="text-[13px] font-semibold text-v4-heading mb-2">
            {tr('Eligible Shipped Orders (or scan orders after creating)', '可选待交接已发货订单（也可建单后再扫码加入）')}
          </div>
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
              { title: tr('Order No', '出库单号'), dataIndex: 'orderNo', width: 150 },
              { title: tr('Tracking No', '跟踪号'), dataIndex: 'trackingNo', width: 160 },
              { title: tr('Customer', '客户'), dataIndex: 'customerName', ellipsis: true },
              { title: tr('Boxes', '箱数'), dataIndex: 'boxCount', width: 65 },
              { title: tr('Weight (kg)', '重量(kg)'), dataIndex: 'weightKg', width: 95 },
            ]}
          />
          <Form.Item name="remark" label={tr('Remark', '备注')} className="mt-3">
            <Input maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={
          handoverTarget
            ? `${tr('Carrier Handover Sign-off', '承运商交接签收')} · ${handoverTarget.manifestNo}`
            : tr('Carrier Handover Sign-off', '交接签收')
        }
        open={!!handoverTarget}
        onOk={submitHandover}
        confirmLoading={handingOver}
        onCancel={() => setHandoverTarget(null)}
        okText={tr('Confirm Handover', '确认签收')}
        cancelText={tr('Cancel', '取消')}
        destroyOnHidden
      >
        <Form form={handoverForm} layout="vertical" preserve={false}>
          <Form.Item
            name="driverName"
            label={tr('Driver / Carrier Signatory', '司机 / 承运商签收人')}
            rules={[{ required: true, message: tr('Please enter driver name', '请填写司机姓名') }]}
          >
            <Input placeholder="e.g. Mike Chen" />
          </Form.Item>
          <Form.Item name="driverPhone" label={tr('Phone (Optional)', '联系电话（选填）')}>
            <Input />
          </Form.Item>
          <Form.Item name="vehicleNo" label={tr('Vehicle Plate (Optional)', '车牌号（选填）')}>
            <Input />
          </Form.Item>
          <Form.Item name="remark" label={tr('Handover Notes (Optional)', '交接备注（选填）')}>
            <Input.TextArea rows={2} maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        title={
          detailData
            ? `${tr('Manifest', '交接单')} ${detailData.manifestNo}`
            : tr('Manifest Details', '交接单详情')
        }
        width="min(820px, 100vw)"
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        extra={
          <Button icon={<PrinterOutlined />} onClick={() => window.print()}>
            {tr('Print Manifest', '打印交接单')}
          </Button>
        }
      >
        {detailData && (
          <div className="flex flex-col gap-4">
            <Descriptions size="small" column={2} bordered>
              <Descriptions.Item label={tr('Manifest No', '交接单号')}>
                <span className="v4-mono font-semibold">{detailData.manifestNo}</span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Status', '状态')}>
                <V4StatusPill
                  label={tr(
                    STATUS_META[detailData.status as ManifestStatus]?.en ?? detailData.status,
                    STATUS_META[detailData.status as ManifestStatus]?.zh ?? detailData.status,
                  )}
                  tone={STATUS_META[detailData.status as ManifestStatus]?.tone ?? 'neutral'}
                />
              </Descriptions.Item>
              <Descriptions.Item label={tr('Warehouse', '仓库')}>
                {detailData.warehouseCode || '—'}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Carrier', '承运商')}>{detailData.carrier}</Descriptions.Item>
              <Descriptions.Item label={tr('Orders / Boxes', '订单数 / 箱数')}>
                <span className="v4-mono">
                  {detailData.orderCount} / {detailData.boxCount}
                </span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Total Weight', '总重')}>
                <span className="v4-mono">{detailData.totalWeightKg} kg</span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Driver / Plate', '司机 / 车牌')}>
                {detailData.driverName
                  ? `${detailData.driverName}${detailData.vehicleNo ? ` (${detailData.vehicleNo})` : ''}`
                  : '—'}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Handed Over At', '交接时间')}>
                <span className="v4-mono">{fmtDate(detailData.handedOverAt)}</span>
              </Descriptions.Item>
            </Descriptions>

            {canManage && detailData.status === 'DRAFT' && (
              <Space>
                <Input
                  value={scanCode}
                  onChange={(e) => setScanCode(e.target.value)}
                  onPressEnter={handleScanAdd}
                  placeholder={tr('Scan or enter tracking / order no to add', '扫描或输入跟踪号 / 出库单号加入')}
                  className="v4-mono"
                  style={{ width: 320 }}
                />
                <Button type="primary" loading={addingScan} onClick={handleScanAdd}>
                  {tr('Scan Add', '扫码加入')}
                </Button>
              </Space>
            )}

            <Table
              rowKey="id"
              pagination={false}
              size="small"
              dataSource={detailData.items ?? []}
              columns={[
                { title: tr('Order No', '出库单号'), dataIndex: 'orderNo', width: 160 },
                { title: tr('Tracking No', '跟踪号'), dataIndex: 'trackingNo', width: 170, render: (v) => v || '—' },
                { title: tr('Customer', '客户'), dataIndex: 'customerName', ellipsis: true },
                { title: tr('Boxes', '箱数'), dataIndex: 'boxCount', width: 65 },
                { title: tr('Weight (kg)', '重量(kg)'), dataIndex: 'weightKg', width: 95 },
                ...(canManage && detailData.status === 'DRAFT'
                  ? [
                      {
                        title: tr('Action', '操作'),
                        width: 80,
                        render: (_: any, it: any) => (
                          <Popconfirm
                            title={tr('Remove this order?', '确认移出？')}
                            onConfirm={() => handleRemoveOrder(it.outboundOrderId)}
                          >
                            <button
                              type="button"
                              className="border-0 bg-transparent p-0 text-v4-red hover:opacity-80 cursor-pointer"
                            >
                              <DeleteOutlined />
                            </button>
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
    </div>
  );
};

export default ShipmentMain;
