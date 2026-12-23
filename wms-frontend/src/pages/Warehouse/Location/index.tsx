import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  Descriptions,
  Drawer,
  Empty,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tooltip,
} from 'antd';
import { EnvironmentOutlined, PrinterOutlined, UploadOutlined } from '@ant-design/icons';
import request from '../../../utils/request';
import WarehouseConfigDrawer from './WarehouseConfigDrawer';
import CsvBulkImportModal from '../../../components/v4/CsvBulkImportModal';
import BarcodeBatchModal from '../../../components/v4/BarcodeBatchModal';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  V4Card,
  V4KpiCard,
  V4PageHeader,
  V4Segmented,
  V4StatusPill,
  IconAlert,
  IconDashboard,
  IconInbound,
  IconOutbound,
  IconRefresh,
  IconTransit,
  IconWarehouse,
  type V4Tone,
} from '../../../components/v4';

type LocationStatus = 'EMPTY' | 'OCCUPIED' | 'RESERVED' | 'DISABLED';
type StatusFilter = 'ALL' | LocationStatus;

// Mirrors the Prisma Location row returned by GET /locations.
// zone / row / col / floor are all nullable in the schema and are null on most
// real rows, so nothing here may assume a dense row×col×floor grid.
interface LocationRow {
  id: string;
  code: string;
  warehouseId: string;
  zone: string | null;
  row: string | null;
  col: number | null;
  floor: number | null;
  status: LocationStatus;
  updatedAt: string;
}

interface WarehouseOpt {
  id: string;
  code: string;
  name: string;
  address?: string | null;
  timezone?: string;
  isActive?: boolean;
}

const STATUS_META: Record<
  LocationStatus,
  { tone: V4Tone; en: string; zh: string }
> = {
  OCCUPIED: { tone: 'green', en: 'Occupied', zh: '已占用' },
  EMPTY: { tone: 'neutral', en: 'Empty', zh: '空闲' },
  RESERVED: { tone: 'amber', en: 'Reserved', zh: '预留' },
  DISABLED: { tone: 'red', en: 'Disabled', zh: '停用' },
};

const TILE_STYLE: Record<LocationStatus, React.CSSProperties> = {
  OCCUPIED: {
    backgroundColor: 'var(--status-green-bg)',
    color: 'var(--status-green)',
    border: '1px solid var(--status-green)',
  },
  EMPTY: {
    backgroundColor: 'var(--bg-elevated)',
    color: 'var(--text-secondary)',
    border: '1px solid var(--border-subtle)',
  },
  RESERVED: {
    backgroundColor: 'var(--status-amber-bg)',
    color: 'var(--status-amber)',
    border: '1px solid var(--status-amber-dot)',
  },
  DISABLED: {
    backgroundColor: 'var(--status-red-bg)',
    color: 'var(--status-red)',
    border: '1px dashed var(--status-red)',
    opacity: 0.72,
  },
};

const UNZONED_KEY = '__UNZONED__';

const LocationMap: React.FC = () => {
  const { tr } = useI18n();
  const canWrite = useCan('location.write'); // PUT /locations/:id — admin only
  const canManageWarehouses = useCan('warehouse.write'); // POST/PUT /warehouses — SUPER_ADMIN only

  const [locations, setLocations] = useState<LocationRow[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseOpt[]>([]);
  const [allWarehouses, setAllWarehouses] = useState<WarehouseOpt[]>([]);
  const [whDrawerOpen, setWhDrawerOpen] = useState(false);
  const [configDrawerOpen, setConfigDrawerOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importWhId, setImportWhId] = useState<string>('');
  const [importMode, setImportMode] = useState<'UPSERT' | 'CREATE_ONLY'>('UPSERT');
  const [barcodeOpen, setBarcodeOpen] = useState(false);
  const [whModalOpen, setWhModalOpen] = useState(false);
  const [editingWh, setEditingWh] = useState<WarehouseOpt | null>(null);
  const [whSaving, setWhSaving] = useState(false);
  const [whForm] = Form.useForm();
  const [warehouseId, setWarehouseId] = useState<string>('');
  const [status, setStatus] = useState<StatusFilter>('ALL');
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState<LocationRow | null>(null);
  const [nextStatus, setNextStatus] = useState<LocationStatus>('EMPTY');
  const [saving, setSaving] = useState(false);

  const loadLocations = useCallback(async () => {
    setLoading(true);
    try {
      const res: any = await request.get('/locations', {
        params: {
          warehouseId: warehouseId || undefined,
          status: status === 'ALL' ? undefined : status,
        },
      });
      setLocations(res?.data ?? []);
    } catch {
      // request.ts interceptor surfaces errors
    } finally {
      setLoading(false);
    }
  }, [warehouseId, status]);

  const loadWarehouses = useCallback(async () => {
    try {
      const res: any = await request.get('/warehouses');
      setWarehouses(res?.data ?? []);
      if (canManageWarehouses) {
        const allRes: any = await request.get('/warehouses', {
          params: { includeInactive: 'true' },
        });
        setAllWarehouses(allRes?.data ?? []);
      }
    } catch {
      // handled by interceptor
    }
  }, [canManageWarehouses]);

  useEffect(() => {
    loadWarehouses();
  }, [loadWarehouses]);

  const notifyWarehousesUpdated = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('cherry-wms:warehouses-updated'));
    }
  };

  const openCreateWarehouse = () => {
    setEditingWh(null);
    whForm.resetFields();
    whForm.setFieldsValue({ timezone: 'America/Toronto' });
    setWhModalOpen(true);
  };

  const openEditWarehouse = (row: WarehouseOpt) => {
    setEditingWh(row);
    whForm.setFieldsValue({
      code: row.code,
      name: row.name,
      address: row.address ?? '',
      timezone: row.timezone ?? 'UTC',
    });
    setWhModalOpen(true);
  };

  const handleSaveWarehouse = async () => {
    const values = await whForm.validateFields();
    setWhSaving(true);
    try {
      if (editingWh) {
        await request.put(`/warehouses/${editingWh.id}`, {
          name: String(values.name).trim(),
          address: values.address?.trim() || '',
          timezone: values.timezone?.trim() || 'UTC',
        });
        message.success(tr('Warehouse updated', '仓库信息已更新'));
      } else {
        await request.post('/warehouses', {
          code: String(values.code).trim().toUpperCase(),
          name: String(values.name).trim(),
          address: values.address?.trim() || undefined,
          timezone: values.timezone?.trim() || 'UTC',
        });
        message.success(tr('Warehouse created', '仓库创建成功'));
      }
      setWhModalOpen(false);
      await loadWarehouses();
      notifyWarehousesUpdated();
    } catch {
      // handled by interceptor
    } finally {
      setWhSaving(false);
    }
  };

  const handleToggleWarehouse = async (row: WarehouseOpt, isActive: boolean) => {
    try {
      await request.put(`/warehouses/${row.id}/status`, { isActive });
      message.success(
        isActive
          ? tr(`Warehouse ${row.code} enabled`, `仓库 ${row.code} 已启用`)
          : tr(`Warehouse ${row.code} disabled`, `仓库 ${row.code} 已停用`),
      );
      await loadWarehouses();
      notifyWarehousesUpdated();
    } catch {
      // handled by interceptor
    }
  };

  useEffect(() => {
    loadLocations();
  }, [loadLocations]);

  // Stats are computed over whatever the current filter returned, so the header
  // always describes the board actually on screen.
  const stats = useMemo(() => {
    const by = (s: LocationStatus) =>
      locations.filter((l) => l.status === s).length;
    const occupied = by('OCCUPIED');
    const reserved = by('RESERVED');
    const usable = locations.filter((l) => l.status !== 'DISABLED').length;
    return {
      total: locations.length,
      occupied,
      empty: by('EMPTY'),
      reserved,
      disabled: by('DISABLED'),
      utilRate: usable ? Math.round(((occupied + reserved) / usable) * 100) : 0,
    };
  }, [locations]);

  // Grouped by zone — the only positional field populated on real rows.
  const zones = useMemo(() => {
    const map = new Map<string, LocationRow[]>();
    for (const l of locations) {
      const key = l.zone || UNZONED_KEY;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(l);
    }
    return [...map.entries()].sort(([a], [b]) => {
      if (a === UNZONED_KEY) return 1;
      if (b === UNZONED_KEY) return -1;
      return a.localeCompare(b);
    });
  }, [locations]);

  const openDetail = (loc: LocationRow) => {
    setDetail(loc);
    setNextStatus(loc.status);
  };

  const saveStatus = async () => {
    if (!detail) return;
    setSaving(true);
    try {
      await request.put(`/locations/${detail.id}`, { status: nextStatus });
      const meta = STATUS_META[nextStatus];
      message.success(
        tr(
          `${detail.code} status updated to ${meta.en}`,
          `${detail.code} 状态已更新为${meta.zh}`
        )
      );
      setDetail(null);
      loadLocations();
    } catch {
      // request.ts interceptor surfaces errors
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Bin Location Map', '仓库库位大屏')}
        subtitle={tr(
          'Monitor bin occupancy, reservations, and availability grouped by warehouse zone',
          '按库区查看库位使用状态'
        )}
        extra={
          <Space>
            {canManageWarehouses && (
              <button
                type="button"
                onClick={() => {
                  loadWarehouses();
                  setWhDrawerOpen(true);
                }}
                className="v4-btn-ghost"
              >
                <IconWarehouse size={16} />
                <span>{tr('Manage Warehouses', '仓库管理')}</span>
              </button>
            )}
            {canWrite && (
              <button
                type="button"
                onClick={() => {
                  setImportWhId(warehouseId || warehouses[0]?.id || '');
                  setImportOpen(true);
                }}
                className="v4-btn-ghost"
              >
                <UploadOutlined />
                <span>{tr('Import Locations CSV', '批量导入库位')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setBarcodeOpen(true)}
              className="v4-btn-ghost"
            >
              <PrinterOutlined />
              <span>{tr('Print Bin Barcodes', '打印库位条码')}</span>
            </button>
            {canWrite && (
              <button
                type="button"
                onClick={() => setConfigDrawerOpen(true)}
                className="v4-btn-ghost"
              >
                <span>{tr('Zones & Bin Types', '分区 / 库位类型')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={loadLocations}
              disabled={loading}
              className="v4-btn-primary"
            >
              <IconRefresh className={loading ? 'animate-spin' : ''} />
              <span>{tr('Refresh', '刷新')}</span>
            </button>
          </Space>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3.5">
        <V4KpiCard
          icon={<IconWarehouse size={21} />}
          value={stats.total}
          label={tr('Total Bins', '库位总数')}
          tone="neutral"
        />
        <V4KpiCard
          icon={<IconInbound size={21} />}
          value={stats.occupied}
          label={tr('Occupied', '已占用')}
          tone="green"
        />
        <V4KpiCard
          icon={<IconOutbound size={21} />}
          value={stats.empty}
          label={tr('Empty', '空闲')}
          tone="chart2"
        />
        <V4KpiCard
          icon={<IconTransit size={21} />}
          value={stats.reserved}
          label={tr('Reserved', '预留')}
          tone="amber"
        />
        <V4KpiCard
          icon={<IconAlert size={21} />}
          value={stats.disabled}
          label={tr('Disabled', '停用')}
          tone="red"
        />
        <V4KpiCard
          icon={<IconDashboard size={21} />}
          value={`${stats.utilRate}%`}
          label={tr('Utilization', '利用率')}
          tone="primary"
        />
      </div>

      <V4Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <select
              aria-label={tr('Warehouse', '仓库')}
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
              className="v4-select min-w-[210px]"
            >
              <option value="">{tr('All Warehouses', '全部仓库')}</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code}
                  {w.name ? ` · ${w.name}` : ''}
                </option>
              ))}
            </select>

            <V4Segmented<StatusFilter>
              value={status}
              onChange={setStatus}
              options={[
                { value: 'ALL', label: tr('All', '全部') },
                { value: 'OCCUPIED', label: tr('Occupied', '已占用') },
                { value: 'EMPTY', label: tr('Empty', '空闲') },
                { value: 'RESERVED', label: tr('Reserved', '预留') },
                { value: 'DISABLED', label: tr('Disabled', '停用') },
              ]}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(Object.keys(STATUS_META) as LocationStatus[]).map((key) => (
              <V4StatusPill
                key={key}
                tone={STATUS_META[key].tone}
                label={tr(STATUS_META[key].en, STATUS_META[key].zh)}
              />
            ))}
          </div>
        </div>
      </V4Card>

      <Spin spinning={loading}>
        {zones.length === 0 ? (
          <V4Card>
            <Empty
              description={tr(
                'No bin locations match the current filter',
                '当前筛选条件下没有库位'
              )}
            />
          </V4Card>
        ) : (
          <div className="space-y-4">
            {zones.map(([zone, list]) => {
              const zoneTitle =
                zone === UNZONED_KEY
                  ? tr('Unzoned', '未分区')
                  : tr(`Zone ${zone}`, `${zone} 区`);
              return (
                <V4Card
                  key={zone}
                  title={
                    <span className="inline-flex items-center gap-2">
                      <EnvironmentOutlined style={{ color: 'var(--primary)' }} />
                      <span>{zoneTitle}</span>
                      <V4StatusPill
                        tone="primary"
                        showDot={false}
                        label={<span className="v4-mono">{list.length}</span>}
                      />
                    </span>
                  }
                >
                  <div className="flex flex-wrap gap-2.5">
                    {list.map((loc) => {
                      const meta = STATUS_META[loc.status];
                      return (
                        <Tooltip
                          key={loc.id}
                          title={
                            <div>
                              <div className="v4-mono font-bold">{loc.code}</div>
                              <div>
                                {tr('Status:', '状态：')} {tr(meta.en, meta.zh)}
                              </div>
                              {loc.row && (
                                <div>
                                  {tr('Row:', '排：')} {loc.row}
                                </div>
                              )}
                              {loc.col != null && (
                                <div>
                                  {tr('Col:', '列：')} {loc.col}
                                </div>
                              )}
                            </div>
                          }
                        >
                          <button
                            type="button"
                            onClick={() => openDetail(loc)}
                            className="v4-mono flex h-[46px] min-w-[96px] items-center justify-center rounded-[12px] px-3 text-[12px] font-semibold transition-transform hover:-translate-y-0.5 cursor-pointer"
                            style={TILE_STYLE[loc.status]}
                          >
                            {loc.code}
                          </button>
                        </Tooltip>
                      );
                    })}
                  </div>
                </V4Card>
              );
            })}
          </div>
        )}
      </Spin>

      <Modal
        title={
          <Space>
            <EnvironmentOutlined style={{ color: 'var(--primary)' }} />
            <span className="v4-mono">{detail?.code}</span>
          </Space>
        }
        open={!!detail}
        onCancel={() => setDetail(null)}
        destroyOnHidden
        footer={[
          <Button key="close" onClick={() => setDetail(null)}>
            {tr('Close', '关闭')}
          </Button>,
          <Button
            key="save"
            type="primary"
            loading={saving}
            disabled={!canWrite || nextStatus === detail?.status}
            onClick={saveStatus}
          >
            {tr('Save Status', '保存状态')}
          </Button>,
        ]}
      >
        {detail && (
          <Descriptions column={2} size="small" bordered>
            <Descriptions.Item label={tr('Bin Code', '库位编码')} span={2}>
              <span className="v4-mono font-semibold text-v4-heading">
                {detail.code}
              </span>
            </Descriptions.Item>
            <Descriptions.Item label={tr('Zone', '库区')}>
              {detail.zone || '—'}
            </Descriptions.Item>
            <Descriptions.Item label={tr('Floor', '楼层')}>
              {detail.floor ?? '—'}
            </Descriptions.Item>
            <Descriptions.Item label={tr('Row', '排')}>
              {detail.row || '—'}
            </Descriptions.Item>
            <Descriptions.Item label={tr('Column', '列')}>
              {detail.col ?? '—'}
            </Descriptions.Item>
            <Descriptions.Item label={tr('Current Status', '当前状态')} span={2}>
              <V4StatusPill
                tone={STATUS_META[detail.status].tone}
                label={tr(
                  STATUS_META[detail.status].en,
                  STATUS_META[detail.status].zh
                )}
              />
            </Descriptions.Item>
            <Descriptions.Item label={tr('Change Status', '变更为')} span={2}>
              <Select
                value={nextStatus}
                onChange={(v) => setNextStatus(v as LocationStatus)}
                disabled={!canWrite}
                style={{ width: 170 }}
                options={(Object.keys(STATUS_META) as LocationStatus[]).map(
                  (s) => ({
                    value: s,
                    label: tr(STATUS_META[s].en, STATUS_META[s].zh),
                  })
                )}
              />
              {!canWrite && (
                <span className="ml-3 text-[12px] text-v4-muted">
                  {tr('Admin permission required', '仅管理员可修改')}
                </span>
              )}
            </Descriptions.Item>
          </Descriptions>
        )}
      </Modal>

      <Drawer
        open={whDrawerOpen}
        title={tr('Warehouse Configuration', '仓库配置管理')}
        width={680}
        onClose={() => setWhDrawerOpen(false)}
        extra={
          <Button type="primary" onClick={openCreateWarehouse}>
            {tr('New Warehouse', '新建仓库')}
          </Button>
        }
      >
        <Table
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={allWarehouses}
          columns={[
            {
              title: tr('Code', '仓库编码'),
              dataIndex: 'code',
              render: (v: string) => <span className="font-mono font-semibold">{v}</span>,
            },
            { title: tr('Name', '仓库名称'), dataIndex: 'name' },
            {
              title: tr('Timezone', '时区'),
              dataIndex: 'timezone',
              render: (v?: string) => v || 'UTC',
            },
            {
              title: tr('Status', '启用状态'),
              dataIndex: 'isActive',
              render: (v: boolean, row: WarehouseOpt) => (
                <Switch
                  checked={v !== false}
                  onChange={(checked) => handleToggleWarehouse(row, checked)}
                />
              ),
            },
            {
              title: tr('Action', '操作'),
              key: 'action',
              render: (_: unknown, row: WarehouseOpt) => (
                <Button size="small" onClick={() => openEditWarehouse(row)}>
                  {tr('Edit', '编辑')}
                </Button>
              ),
            },
          ]}
        />
      </Drawer>

      <Modal
        open={whModalOpen}
        title={editingWh ? tr('Edit Warehouse', '编辑仓库') : tr('New Warehouse', '新建仓库')}
        onCancel={() => setWhModalOpen(false)}
        onOk={handleSaveWarehouse}
        confirmLoading={whSaving}
        okText={tr('Save', '保存')}
      >
        <Form form={whForm} layout="vertical">
          <Form.Item
            name="code"
            label={tr('Warehouse Code', '仓库编码')}
            rules={[{ required: true, message: tr('Code is required', '请输入仓库编码') }]}
          >
            <Input disabled={Boolean(editingWh)} placeholder="e.g. WH-CA-TOR" />
          </Form.Item>
          <Form.Item
            name="name"
            label={tr('Warehouse Name', '仓库名称')}
            rules={[{ required: true, message: tr('Name is required', '请输入仓库名称') }]}
          >
            <Input placeholder={tr('e.g. Toronto East Hub', '如：多伦多东区仓')} />
          </Form.Item>
          <Form.Item name="address" label={tr('Address', '仓库地址')}>
            <Input placeholder={tr('Street, City, Province, Postal Code', '街道、城市、省/州、邮编')} />
          </Form.Item>
          <Form.Item name="pickupAddress" label={tr('Default Pickup Address', '默认揽收地址')}>
            <Input placeholder={tr('Dock / Carrier pickup address (optional)', '月台/承运商默认揽收地址（可选）')} />
          </Form.Item>
          <Form.Item name="timezone" label={tr('Timezone (IANA)', '时区')}>
            <Input placeholder="America/Toronto" />
          </Form.Item>
        </Form>
      </Modal>

      <WarehouseConfigDrawer
        open={configDrawerOpen}
        onClose={() => setConfigDrawerOpen(false)}
        warehouseId={warehouseId || undefined}
      />

      <CsvBulkImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title={tr('Bulk Import Warehouse Locations (CSV)', '批量导入仓库库位（CSV）')}
        subtitle={tr(
          'Import hundreds of bin locations in seconds with dry-run validation. Existing OCCUPIED bins will never be reset to EMPTY.',
          '支持一键导入大批库位并提供 Dry-Run 校验预览与错误 CSV 下载；已占用库位不会被覆盖为空闲。',
        )}
        templateEndpoint="/locations/import-template"
        importEndpoint="/locations/bulk-import"
        extraPayload={{ warehouseId: importWhId || undefined, mode: importMode }}
        validateBeforeSubmit={() =>
          !importWhId ? tr('Please select a target warehouse', '请先选择目标仓库') : null
        }
        controls={
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="text-[12px] font-medium text-v4-muted mb-1">
                {tr('Target Warehouse', '目标仓库')}
              </div>
              <Select
                style={{ width: '100%' }}
                value={importWhId || undefined}
                onChange={(v) => setImportWhId(v)}
                placeholder={tr('Select warehouse', '选择目标仓库')}
                options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
              />
            </div>
            <div>
              <div className="text-[12px] font-medium text-v4-muted mb-1">
                {tr('Conflict Handling', '已存在库位处理方式')}
              </div>
              <Select
                style={{ width: '100%' }}
                value={importMode}
                onChange={(v) => setImportMode(v)}
                options={[
                  { value: 'UPSERT', label: tr('Upsert (Create new & update metadata)', '新增并更新已有库位属性（UPSERT）') },
                  { value: 'CREATE_ONLY', label: tr('Create Only (Reject duplicates)', '仅新增（已有库位报错拒绝）') },
                ]}
              />
            </div>
          </div>
        }
        onCommitted={() => void loadLocations()}
      />

      <BarcodeBatchModal
        open={barcodeOpen}
        onClose={() => setBarcodeOpen(false)}
        targetType="LOCATION"
        warehouseId={warehouseId || undefined}
        scopeLabel={
          warehouseId
            ? tr(
                `Target: active bins in selected warehouse (${locations.length} loaded)`,
                `打印范围：当前筛选仓库的启用库位（当前已加载 ${locations.length} 个）`,
              )
            : tr(
                `Target: all active bins across accessible warehouses (up to 250)`,
                `打印范围：当前权限下所有启用库位（单批最多 250 个）`,
              )
        }
      />
    </div>
  );
};

export default LocationMap;
