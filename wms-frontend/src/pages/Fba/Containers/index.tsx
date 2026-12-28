import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Tag,
} from 'antd';
import {
  CheckCircleOutlined,
  SwapOutlined,
  TruckOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { formatCustomerLabel } from '../../../utils/customerLabel';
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
} from '../../../components/v4';

const AMAZON_PALLET_MAX_HEIGHT_CM = 182.9;

type LpnStatus = 'IN_STORAGE' | 'STAGED' | 'DISPATCHED';
type ContainerType = 'PALLET' | 'TRANSIT_CARTON';

interface LpnContainerRow {
  id: string;
  lpnCode: string;
  containerType: ContainerType;
  warehouseId: string;
  warehouse?: { id: string; code: string; name: string } | null;
  customerId: string;
  customer?: { id: string; code?: string; name: string } | null;
  locationId?: string | null;
  location?: { id: string; code: string; zone?: string | null } | null;
  fbaTransferId?: string | null;
  fbaOrderId?: string | null;
  boxCount: number;
  storageType: string;
  lengthCm?: number | string | null;
  widthCm?: number | string | null;
  heightCm?: number | string | null;
  volumeCbm?: number | string | null;
  grossWeightKg?: number | string | null;
  ageDays?: number;
  exceedsAmazonHeightLimit?: boolean;
  status: LpnStatus;
  inboundDate: string;
  dispatchedAt?: string | null;
  remark?: string | null;
  createdAt: string;
}

const STATUS_TONE: Record<LpnStatus, V4Tone> = {
  IN_STORAGE: 'green',
  STAGED: 'amber',
  DISPATCHED: 'neutral',
};

const toNum = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const calcAgeDays = (row: LpnContainerRow): number => {
  if (typeof row.ageDays === 'number') return row.ageDays;
  if (!row.inboundDate) return 1;
  const ts = new Date(row.inboundDate).getTime();
  if (!Number.isFinite(ts)) return 1;
  return Math.max(1, Math.floor((Date.now() - ts) / 86_400_000) + 1);
};

const FbaContainersPage: React.FC = () => {
  const { tr } = useI18n();
  const [rows, setRows] = useState<LpnContainerRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');

  const [warehouses, setWarehouses] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [customers, setCustomers] = useState<Array<{ id: string; code?: string; name: string }>>([]);
  const [locations, setLocations] = useState<Array<{ id: string; code: string; warehouseId: string }>>([]);

  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createForm] = Form.useForm();
  const watchedType = Form.useWatch('containerType', createForm) as ContainerType | undefined;
  const watchedWarehouseId = Form.useWatch('warehouseId', createForm) as string | undefined;
  const watchedL = Form.useWatch('lengthCm', createForm);
  const watchedW = Form.useWatch('widthCm', createForm);
  const watchedH = Form.useWatch('heightCm', createForm);

  const [moveTarget, setMoveTarget] = useState<LpnContainerRow | null>(null);
  const [moveLocId, setMoveLocId] = useState<string | undefined>();
  const [moving, setMoving] = useState(false);

  const loadMasterData = useCallback(async () => {
    try {
      const [whRes, custRes, locRes]: any[] = await Promise.all([
        request.get('/warehouses'),
        request.get('/customers', { params: { pageSize: 200 } }),
        request.get('/locations', { params: { pageSize: 300 } }),
      ]);
      setWarehouses((whRes?.data ?? []).filter((w: any) => w.isActive !== false));
      setCustomers(custRes?.data ?? []);
      setLocations(locRes?.data ?? []);
    } catch {
      // request interceptor surfaces errors
    }
  }, []);

  const fetchRows = useCallback(
    async (p = page, ps = pageSize, st = statusFilter, ct = typeFilter, kw = appliedKeyword) => {
      setLoading(true);
      try {
        const res: any = await request.get('/lpn-containers', {
          params: {
            page: p,
            pageSize: ps,
            status: st !== 'ALL' ? st : undefined,
            containerType: ct !== 'ALL' ? ct : undefined,
            q: kw.trim() || undefined,
          },
        });
        const list: LpnContainerRow[] = Array.isArray(res?.data) ? res.data : [];
        setRows(list);
        setTotal(res?.pagination?.total ?? list.length);
      } catch {
        // request interceptor surfaces errors
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, statusFilter, typeFilter, appliedKeyword],
  );

  useEffect(() => {
    void loadMasterData();
  }, [loadMasterData]);

  useEffect(() => {
    void fetchRows(page, pageSize, statusFilter, typeFilter, appliedKeyword);
  }, [fetchRows, page, pageSize, statusFilter, typeFilter, appliedKeyword]);

  const reload = () => void fetchRows(page, pageSize, statusFilter, typeFilter, appliedKeyword);

  const kpis = useMemo(() => {
    const active = rows.filter((r) => r.status !== 'DISPATCHED');
    const pallets = active.filter((r) => r.containerType === 'PALLET').length;
    const cartons = active.filter((r) => r.containerType === 'TRANSIT_CARTON').length;
    const totalCbm = active.reduce((sum, r) => sum + toNum(r.volumeCbm), 0);
    const overHeight = active.filter(
      (r) => r.exceedsAmazonHeightLimit || (r.containerType === 'PALLET' && toNum(r.heightCm) > AMAZON_PALLET_MAX_HEIGHT_CM),
    ).length;
    return { pallets, cartons, totalCbm, overHeight };
  }, [rows]);

  const previewCbm = useMemo(() => {
    const l = toNum(watchedL);
    const w = toNum(watchedW);
    const h = toNum(watchedH);
    if (l > 0 && w > 0 && h > 0) {
      return ((l * w * h) / 1_000_000).toFixed(4);
    }
    return null;
  }, [watchedL, watchedW, watchedH]);

  const isPreviewOverHeight =
    (watchedType ?? 'PALLET') === 'PALLET' && toNum(watchedH) > AMAZON_PALLET_MAX_HEIGHT_CM;

  const filteredCreateLocations = useMemo(
    () =>
      watchedWarehouseId
        ? locations.filter((l) => l.warehouseId === watchedWarehouseId)
        : locations,
    [locations, watchedWarehouseId],
  );

  const openCreateModal = () => {
    createForm.resetFields();
    createForm.setFieldsValue({
      containerType: 'PALLET',
      storageType: 'FBA',
      boxCount: 1,
      enforceAmazonHeightLimit: true,
      warehouseId: warehouses[0]?.id,
    });
    setCreateOpen(true);
  };

  const applyNorthAmericaPalletPreset = () => {
    createForm.setFieldsValue({
      containerType: 'PALLET',
      lengthCm: 121.9,
      widthCm: 101.6,
      heightCm: 150,
    });
  };

  const submitCreate = async () => {
    try {
      const vals = await createForm.validateFields();
      setCreating(true);
      const res: any = await request.post('/lpn-containers', {
        warehouseId: vals.warehouseId,
        customerId: vals.customerId,
        containerType: vals.containerType,
        storageType: vals.storageType || 'FBA',
        locationId: vals.locationId || undefined,
        fbaTransferId: vals.fbaTransferId?.trim() || undefined,
        fbaOrderId: vals.fbaOrderId?.trim() || undefined,
        boxCount: vals.boxCount ? Number(vals.boxCount) : 1,
        lengthCm: Number(vals.lengthCm),
        widthCm: Number(vals.widthCm),
        heightCm: Number(vals.heightCm),
        grossWeightKg: Number(vals.grossWeightKg),
        enforceAmazonHeightLimit: Boolean(vals.enforceAmazonHeightLimit),
        remark: vals.remark?.trim() || undefined,
      });
      if (res?.data?.exceedsAmazonHeightLimit) {
        message.warning(
          tr(
            `LPN ${res.data.lpnCode} registered with Amazon >182.9cm height warning`,
            `容器 ${res.data.lpnCode} 已登记（提示：高度已超过亚马逊 182.9cm 限高）`,
          ),
        );
      } else {
        message.success(
          tr(
            `LPN container ${res?.data?.lpnCode ?? ''} registered`,
            `容器 ${res?.data?.lpnCode ?? ''} 登记成功`,
          ),
        );
      }
      setCreateOpen(false);
      reload();
    } catch (err: any) {
      if (err?.errorFields) return;
    } finally {
      setCreating(false);
    }
  };

  const submitMoveLocation = async () => {
    if (!moveTarget) return;
    if (!moveLocId) {
      message.warning(tr('Please select a target bin', '请选择目标板位/库位'));
      return;
    }
    setMoving(true);
    try {
      await request.put(`/lpn-containers/${moveTarget.id}/location`, {
        locationId: moveLocId,
      });
      message.success(tr(`Container ${moveTarget.lpnCode} moved`, `容器 ${moveTarget.lpnCode} 已移位`));
      setMoveTarget(null);
      reload();
    } catch {
      // request interceptor surfaces errors
    } finally {
      setMoving(false);
    }
  };

  const runAction = async (row: LpnContainerRow, action: 'stage' | 'unstage' | 'dispatch') => {
    try {
      await request.post(`/lpn-containers/${row.id}/${action}`);
      const label =
        action === 'stage'
          ? tr('staged for shipment', '已备货待发')
          : action === 'unstage'
            ? tr('returned to storage', '已退回在库')
            : tr('dispatched (daily rent stopped)', '已发运并停止计租');
      message.success(`${row.lpnCode} ${label}`);
      reload();
    } catch {
      // request interceptor surfaces errors
    }
  };

  const statusLabel = (st: LpnStatus) => {
    if (st === 'IN_STORAGE') return tr('In Storage', '在库计租');
    if (st === 'STAGED') return tr('Staged', '备货待发');
    return tr('Dispatched', '已发运');
  };

  const columns: V4Column<LpnContainerRow>[] = [
    {
      key: 'lpnCode',
      title: tr('LPN Code', '容器编码 (LPN)'),
      width: 180,
      mono: true,
      render: (r) => (
        <div className="flex flex-col gap-0.5">
          <span className="v4-mono font-semibold text-v4-ink">{r.lpnCode}</span>
          {r.remark && (
            <span className="text-[11px] text-v4-muted truncate max-w-[165px]">{r.remark}</span>
          )}
        </div>
      ),
    },
    {
      key: 'containerType',
      title: tr('Type', '维度'),
      width: 96,
      render: (r) => (
        <Tag color={r.containerType === 'PALLET' ? 'blue' : 'cyan'}>
          {r.containerType === 'PALLET' ? tr('Pallet', '整托') : tr('Transit Box', '中转整箱')}
        </Tag>
      ),
    },
    {
      key: 'customer',
      title: tr('Customer', '货主'),
      width: 150,
      render: (r) => r.customer?.name ?? '—',
    },
    {
      key: 'location',
      title: tr('Warehouse / Bin', '仓库 / 库位'),
      width: 155,
      mono: true,
      render: (r) => (
        <span className="v4-mono text-[12px]">
          {r.warehouse?.code ?? '—'} / {r.location?.code ?? tr('Staging', '暂存区')}
        </span>
      ),
    },
    {
      key: 'dims',
      title: tr('Dims (cm) & CBM', '尺寸 (cm) / 体积'),
      width: 200,
      mono: true,
      render: (r) => {
        const h = toNum(r.heightCm);
        const overH =
          r.exceedsAmazonHeightLimit ||
          (r.containerType === 'PALLET' && h > AMAZON_PALLET_MAX_HEIGHT_CM);
        const dims =
          r.lengthCm && r.widthCm && r.heightCm
            ? `${toNum(r.lengthCm)}×${toNum(r.widthCm)}×${h}`
            : '—';
        return (
          <div className="flex flex-col gap-0.5">
            <span className="v4-mono text-[12px] text-v4-ink">
              {dims}{' '}
              {overH && (
                <Tag color="error" icon={<WarningOutlined />} style={{ marginLeft: 4 }}>
                  {'>'}182.9cm
                </Tag>
              )}
            </span>
            <span className="v4-mono text-[11px] text-v4-muted">
              {r.volumeCbm ? `${toNum(r.volumeCbm).toFixed(4)} CBM` : '—'}
              {r.grossWeightKg ? ` · ${toNum(r.grossWeightKg).toFixed(1)} kg` : ''}
            </span>
          </div>
        );
      },
    },
    {
      key: 'boxCount',
      title: tr('Boxes', '箱数'),
      width: 72,
      align: 'right',
      mono: true,
      render: (r) => <span className="v4-mono">{r.boxCount}</span>,
    },
    {
      key: 'age',
      title: tr('Age (d)', '库龄(天)'),
      width: 82,
      align: 'right',
      mono: true,
      render: (r) => <span className="v4-mono font-semibold">{calcAgeDays(r)}</span>,
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      width: 112,
      render: (r) => <V4StatusPill label={statusLabel(r.status)} tone={STATUS_TONE[r.status]} />,
    },
    {
      key: 'actions',
      title: tr('Actions', '操作'),
      width: 225,
      render: (r) => (
        <Space size={4} wrap>
          {r.status !== 'DISPATCHED' && (
            <Button
              size="small"
              icon={<SwapOutlined />}
              onClick={() => {
                setMoveTarget(r);
                setMoveLocId(r.locationId ?? undefined);
              }}
            >
              {tr('Move', '移位')}
            </Button>
          )}
          {r.status === 'IN_STORAGE' && (
            <Button
              size="small"
              icon={<CheckCircleOutlined />}
              onClick={() => void runAction(r, 'stage')}
            >
              {tr('Stage', '备货')}
            </Button>
          )}
          {r.status === 'STAGED' && (
            <Button size="small" onClick={() => void runAction(r, 'unstage')}>
              {tr('Unstage', '退回在库')}
            </Button>
          )}
          {r.status !== 'DISPATCHED' && (
            <Popconfirm
              title={tr(
                `Mark ${r.lpnCode} as Dispatched? Daily storage billing stops immediately.`,
                `确认将 ${r.lpnCode} 标记为已发运？标记后将停止每日托盘/箱计租。`,
              )}
              onConfirm={() => void runAction(r, 'dispatch')}
            >
              <Button size="small" type="primary" ghost icon={<TruckOutlined />}>
                {tr('Dispatch', '发运')}
              </Button>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('FBA LPN Containers & Pallets', 'FBA 托盘与整箱容器管理 (LPN)')}
        subtitle={tr(
          'Pallet/Carton-level storage tracking, Amazon 72-inch (182.9 cm) height compliance, and daily pallet rent snapshots',
          '面向 FBA 中转的托盘/整箱级 LPN 容器管理，内置亚马逊 72 英寸（182.9cm）打托限高校验与每日按托计租快照',
        )}
        extra={
          <button type="button" onClick={openCreateModal} className="v4-btn-primary">
            <IconPlus />
            <span>{tr('Register LPN Container', '登记托盘 / 整箱 LPN')}</span>
          </button>
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <V4Card>
          <div className="text-[12px] text-v4-muted">{tr('Active Pallets', '在库计租托盘')}</div>
          <div className="mt-1 v4-mono text-[26px] font-bold text-v4-primary">{kpis.pallets}</div>
        </V4Card>
        <V4Card>
          <div className="text-[12px] text-v4-muted">{tr('Active Transit Cartons', '在库中转整箱')}</div>
          <div className="mt-1 v4-mono text-[26px] font-bold text-v4-heading">{kpis.cartons}</div>
        </V4Card>
        <V4Card>
          <div className="text-[12px] text-v4-muted">{tr('Active Volume (CBM)', '在库总体积 (CBM)')}</div>
          <div className="mt-1 v4-mono text-[26px] font-bold text-v4-ink">
            {kpis.totalCbm.toFixed(3)}
          </div>
        </V4Card>
        <V4Card>
          <div className="text-[12px] text-v4-muted">
            {tr('Amazon >182.9cm Warnings', '超亚马逊 182.9cm 限高预警')}
          </div>
          <div
            className={`mt-1 v4-mono text-[26px] font-bold ${
              kpis.overHeight > 0 ? 'text-red-500' : 'text-emerald-600'
            }`}
          >
            {kpis.overHeight}
          </div>
        </V4Card>
      </div>

      <V4Card
        title={tr('LPN Container Registry', 'LPN 容器台账')}
        extra={
          <Space wrap>
            <V4Segmented
              value={typeFilter}
              onChange={(v) => {
                setPage(1);
                setTypeFilter(v);
              }}
              options={[
                { value: 'ALL', label: tr('All Types', '全部维度') },
                { value: 'PALLET', label: tr('Pallets', '整托') },
                { value: 'TRANSIT_CARTON', label: tr('Transit Cartons', '中转整箱') },
              ]}
            />
            <V4Segmented
              value={statusFilter}
              onChange={(v) => {
                setPage(1);
                setStatusFilter(v);
              }}
              options={[
                { value: 'ALL', label: tr('All', '全部') },
                { value: 'IN_STORAGE', label: tr('In Storage', '在库') },
                { value: 'STAGED', label: tr('Staged', '备货') },
                { value: 'DISPATCHED', label: tr('Dispatched', '已发运') },
              ]}
            />
          </Space>
        }
      >
        <V4DataTable
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          emptyText={tr('No LPN containers registered yet', '暂无登记的托盘/整箱 LPN 容器')}
          pagination={{
            current: page,
            pageSize,
            total,
            onChange: (p, ps) => {
              setPage(p);
              setPageSize(ps);
            },
          }}
          toolbar={
            <V4FilterBar
              searchValue={keyword}
              onSearchChange={setKeyword}
              onSearchSubmit={() => {
                setPage(1);
                setAppliedKeyword(keyword);
              }}
              searchPlaceholder={tr(
                'Search LPN code, customer, remark...',
                '搜索 LPN 容器号、货主名称、备注…',
              )}
              onReset={() => {
                setKeyword('');
                setAppliedKeyword('');
                setStatusFilter('ALL');
                setTypeFilter('ALL');
                setPage(1);
              }}
              onRefresh={reload}
              loading={loading}
            />
          }
        />
      </V4Card>

      <Modal
        title={tr('Register FBA LPN Container', '登记 FBA 托盘 / 整箱容器 (LPN)')}
        open={createOpen}
        onOk={submitCreate}
        onCancel={() => setCreateOpen(false)}
        confirmLoading={creating}
        width={680}
        destroyOnHidden
      >
        <Form form={createForm} layout="vertical">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Form.Item
              name="warehouseId"
              label={tr('Warehouse', '所属仓库')}
              rules={[{ required: true }]}
            >
              <Select
                showSearch
                optionFilterProp="label"
                options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
              />
            </Form.Item>
            <Form.Item
              name="customerId"
              label={tr('Customer', '所属货主')}
              rules={[{ required: true }]}
            >
              <Select
                showSearch
                optionFilterProp="label"
                options={customers.map((c) => ({
                  value: c.id,
                  label: formatCustomerLabel(c),
                }))}
              />
            </Form.Item>
            <Form.Item
              name="containerType"
              label={tr('Container Dimension', '容器维度')}
              rules={[{ required: true }]}
            >
              <Select
                options={[
                  { value: 'PALLET', label: tr('PALLET (Bills by Pallet/Day)', 'PALLET 整托（优先按托/天计租）') },
                  {
                    value: 'TRANSIT_CARTON',
                    label: tr('TRANSIT_CARTON (Bills by CBM/Day)', 'TRANSIT_CARTON 中转整箱（按 CBM/天计租）'),
                  },
                ]}
              />
            </Form.Item>
            <Form.Item name="storageType" label={tr('Storage Line', '仓储业务线')}>
              <Select
                options={[
                  { value: 'FBA', label: tr('FBA (Transit / Stock)', 'FBA (中转/备货)') },
                  { value: 'DROPSHIP', label: tr('DROPSHIP (Fulfillment)', 'DROPSHIP (一件代发)') },
                ]}
              />
            </Form.Item>
            <Form.Item name="locationId" label={tr('Storage Bin (Optional)', '存放板位/库位（可选）')}>
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                options={filteredCreateLocations.map((l) => ({ value: l.id, label: l.code }))}
              />
            </Form.Item>
            <Form.Item name="fbaOrderId" label={tr('Linked FBA Order ID (Optional)', '关联 FBA 单 ID（可选）')}>
              <Input placeholder="FBA18ABCDEF" className="v4-mono" />
            </Form.Item>
          </div>

          <div className="mb-2 flex items-center justify-between">
            <span className="text-[12px] font-medium text-v4-muted">
              {tr('Dimensions (cm) & Gross Weight', '外箱/打托尺寸 (cm) 与毛重')}
            </span>
            <Button size="small" type="link" onClick={applyNorthAmericaPalletPreset}>
              {tr('Apply NA 48×40 in Standard Pallet', '一键填入北美标准托 (121.9×101.6×150cm)')}
            </Button>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <Form.Item
              name="lengthCm"
              label={tr('Length (cm)', '长 (cm)')}
              rules={[{ required: true, message: tr('Required', '必填') }]}
            >
              <InputNumber min={1} precision={1} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item
              name="widthCm"
              label={tr('Width (cm)', '宽 (cm)')}
              rules={[{ required: true, message: tr('Required', '必填') }]}
            >
              <InputNumber min={1} precision={1} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item
              name="heightCm"
              label={tr('Height (cm)', '高 (cm)')}
              rules={[{ required: true, message: tr('Required', '必填') }]}
            >
              <InputNumber min={1} precision={1} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="boxCount" label={tr('Boxes', '包含箱数')}>
              <InputNumber min={1} precision={0} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item
              name="grossWeightKg"
              label={tr('Weight (kg)', '毛重 (kg)')}
              rules={[{ required: true, message: tr('Required', '必填') }]}
            >
              <InputNumber min={0.1} precision={2} style={{ width: '100%' }} />
            </Form.Item>
          </div>

          {previewCbm && (
            <div className="mb-3 text-[12px] text-v4-muted v4-mono">
              {tr(`Estimated Volume: ${previewCbm} CBM`, `自动核算体积：${previewCbm} CBM`)}
            </div>
          )}

          {isPreviewOverHeight && (
            <Alert
              type="warning"
              showIcon
              className="mb-3"
              message={tr(
                `Pallet height ${watchedH} cm exceeds Amazon FBA 72-inch (${AMAZON_PALLET_MAX_HEIGHT_CM} cm) limit`,
                `托盘高度 ${watchedH} cm 已超出亚马逊 FBA 单托 72 英寸（${AMAZON_PALLET_MAX_HEIGHT_CM} cm）限高红线，可能被 FC 拒收`,
              )}
            />
          )}

          <Form.Item
            name="enforceAmazonHeightLimit"
            valuePropName="checked"
            label={tr(
              'Hard-block pallets exceeding 182.9 cm (Amazon FBA strict compliance)',
              '开启亚马逊 182.9cm 强制拦截（超限拒绝提交）',
            )}
          >
            <Switch />
          </Form.Item>

          <Form.Item name="remark" label={tr('Remark', '备注')}>
            <Input maxLength={300} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={
          moveTarget
            ? tr(`Move LPN Container · ${moveTarget.lpnCode}`, `容器移位 · ${moveTarget.lpnCode}`)
            : tr('Move Container', '容器移位')
        }
        open={!!moveTarget}
        onOk={submitMoveLocation}
        onCancel={() => setMoveTarget(null)}
        confirmLoading={moving}
        destroyOnHidden
      >
        <div className="space-y-2">
          <div className="text-[12px] text-v4-muted">
            {tr('Select target storage bin', '选择目标板位/库位')}
          </div>
          <Select
            showSearch
            optionFilterProp="label"
            style={{ width: '100%' }}
            value={moveLocId}
            onChange={setMoveLocId}
            options={locations
              .filter((l) => !moveTarget || l.warehouseId === moveTarget.warehouseId)
              .map((l) => ({ value: l.id, label: l.code }))}
          />
        </div>
      </Modal>
    </div>
  );
};

export default FbaContainersPage;
