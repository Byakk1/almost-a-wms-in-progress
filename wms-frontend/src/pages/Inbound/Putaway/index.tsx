import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Alert, Button, Input, InputNumber, Progress, Select, Space } from 'antd';
import { ScanOutlined, EnvironmentOutlined, SaveOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  V4PageHeader,
  V4Card,
  V4DataTable,
  V4StatusPill,
  IconChevronLeft,
  IconAlert,
  IconPda,
  IconWarehouse,
  type V4Column,
} from '../../../components/v4';

const { Option } = Select;

interface BackendTask {
  id: string;
  taskNo: string;
  sku: string;
  productName: string;
  qty: number;
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';
  receivingNo?: string;
  recommendedLocationId?: string | null;
  recommendedLocationCode?: string | null;
  reservedLocationId?: string | null;
  reservedLocationCode?: string | null;
  reservationExpiresAt?: string | null;
}

interface BackendLocation {
  id: string;
  code: string;
  status: 'EMPTY' | 'OCCUPIED' | 'RESERVED' | 'DISABLED';
}

interface PutawayItem {
  key: string;
  taskId: string;
  taskNo: string;
  barcode: string;
  sku: string;
  productName: string;
  qty: number;
  actualQty: number;
  diffReason: string;
  recommendedLocationId: string | null;
  recommendedLocationCode: string | null;
  reservationExpiresAt: string | null;
  actualLocationCode: string | null;
  actualLocationId: string | null;
  status: 'PENDING' | 'DONE';
  scannedAt: string;
}

const PutawayWorkbench: React.FC = () => {
  const { tr } = useI18n();
  const navigate = useNavigate();
  const scanRef = useRef<any>(null);

  const [scanValue, setScanValue] = useState('');
  const [items, setItems] = useState<PutawayItem[]>([]);
  const [lastStatus, setLastStatus] = useState<'idle' | 'ok' | 'error' | 'dup'>('idle');
  const [lastMsg, setLastMsg] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [selectedLocationId, setSelectedLocationId] = useState<string | null>(null);
  const [quickMode, setQuickMode] = useState(false);

  const [pendingTasks, setPendingTasks] = useState<BackendTask[]>([]);
  const [locations, setLocations] = useState<BackendLocation[]>([]);

  const reload = useCallback(async () => {
    try {
      const [tasksRes, locsRes]: any[] = await Promise.all([
        request.get('/putaway-tasks', { params: { status: 'PENDING', pageSize: 100 } }),
        request.get('/locations', { params: { status: 'EMPTY' } }),
      ]);
      setPendingTasks(tasksRes?.data ?? []);
      setLocations(locsRes?.data ?? []);
    } catch {
      // request.ts interceptor surfaces errors
    }
  }, []);

  useEffect(() => {
    reload();
    scanRef.current?.focus();
  }, [reload]);

  const handleScan = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;

    const task = pendingTasks.find((t) => t.sku === trimmed);
    if (!task) {
      setLastStatus('error');
      setLastMsg(tr(`No pending putaway task found for SKU ${trimmed}`, `未找到 SKU 为 ${trimmed} 的待上架任务`));
      message.error(tr(`Unrecognized SKU: ${trimmed}`, `未识别：${trimmed}`));
      setScanValue('');
      return;
    }

    const stagedIdx = items.findIndex((i) => i.taskId === task.id);
    if (stagedIdx !== -1) {
      setLastStatus('dup');
      setLastMsg(tr(`Task ${task.taskNo} is already staged`, `任务 ${task.taskNo} 已在列表中`));
      setScanValue('');
      return;
    }

    const quickLoc =
      quickMode && selectedLocationId
        ? locations.find((l) => l.id === selectedLocationId)
        : null;

    const recLoc =
      !quickLoc && task.recommendedLocationId
        ? locations.find((l) => l.id === task.recommendedLocationId)
        : null;
    const assignedLoc = quickLoc ?? recLoc;

    const newItem: PutawayItem = {
      key: `${task.id}-${Date.now()}`,
      taskId: task.id,
      taskNo: task.taskNo,
      barcode: trimmed,
      sku: task.sku,
      productName: task.productName,
      qty: task.qty,
      actualQty: task.qty,
      diffReason: '',
      recommendedLocationId: task.reservedLocationId ?? task.recommendedLocationId ?? null,
      recommendedLocationCode: task.reservedLocationCode ?? task.recommendedLocationCode ?? null,
      reservationExpiresAt: task.reservationExpiresAt ?? null,
      actualLocationCode: assignedLoc?.code ?? null,
      actualLocationId: assignedLoc?.id ?? null,
      status: assignedLoc ? 'DONE' : 'PENDING',
      scannedAt: new Date().toLocaleTimeString('en-GB'),
    };
    setItems((prev) => [newItem, ...prev]);
    setLastStatus('ok');
    setLastMsg(
      `${task.productName} × ${task.qty}${
        assignedLoc ? ` → ${assignedLoc.code}` : tr(' (bin pending)', '（待分配库位）')
      }`,
    );
    setScanValue('');
  };

  const handleReserveBin = async (item: PutawayItem) => {
    try {
      const res: any = await request.post(`/putaway-tasks/${item.taskId}/reserve`, {
        ttlMinutes: 15,
      });
      const r = res?.data;
      if (r?.locationId && r?.locationCode) {
        setItems((prev) =>
          prev.map((i) =>
            i.key === item.key
              ? {
                  ...i,
                  recommendedLocationId: r.locationId,
                  recommendedLocationCode: r.locationCode,
                  reservationExpiresAt: r.expiresAt ?? null,
                  actualLocationId: r.locationId,
                  actualLocationCode: r.locationCode,
                  status: 'DONE',
                }
              : i,
          ),
        );
        message.success(
          tr(`Reserved bin ${r.locationCode} for 15 min`, `已并发预占库位 ${r.locationCode}（15 分钟有效）`),
        );
      }
    } catch {
      // request.ts interceptor surfaces errors
    }
  };

  const handleAssignLocation = (itemKey: string, locationId: string) => {
    const loc = locations.find((l) => l.id === locationId);
    if (!loc) return;
    setItems((prev) =>
      prev.map((i) =>
        i.key === itemKey
          ? { ...i, actualLocationId: loc.id, actualLocationCode: loc.code, status: 'DONE' }
          : i,
      ),
    );
  };

  const handleActualQtyChange = (itemKey: string, val: number | null) => {
    const nextQty = typeof val === 'number' && Number.isFinite(val) ? Math.max(0, Math.trunc(val)) : 0;
    setItems((prev) =>
      prev.map((i) => (i.key === itemKey ? { ...i, actualQty: nextQty } : i)),
    );
  };

  const handleDiffReasonChange = (itemKey: string, reason: string) => {
    setItems((prev) =>
      prev.map((i) => (i.key === itemKey ? { ...i, diffReason: reason } : i)),
    );
  };

  const handleSubmit = async () => {
    const pending = items.filter((i) => i.status === 'PENDING');
    if (pending.length > 0) {
      message.warning(tr(`${pending.length} item(s) still missing a bin location`, `还有 ${pending.length} 件商品未分配库位`));
      return;
    }
    const missingReason = items.find((i) => i.actualQty !== i.qty && !i.diffReason.trim());
    if (missingReason) {
      message.warning(
        tr(
          `Task ${missingReason.taskNo} has a quantity variance — enter a reason`,
          `任务 ${missingReason.taskNo} 存在数量差异，请填写差异原因`,
        ),
      );
      return;
    }
    setIsSubmitting(true);
    let okCount = 0;
    let diffCount = 0;
    let errCount = 0;
    for (const it of items) {
      if (!it.actualLocationId) continue;
      const isDiff = it.actualQty !== it.qty;
      try {
        await request.put(`/putaway-tasks/${it.taskId}/putaway`, {
          locationId: it.actualLocationId,
          qty: it.actualQty,
          ...(isDiff ? { allowDiff: true, diffReason: it.diffReason.trim() } : {}),
        });
        okCount += 1;
        if (isDiff) diffCount += 1;
      } catch {
        errCount += 1;
      }
    }
    setIsSubmitting(false);
    if (errCount === 0) {
      message.success(
        diffCount > 0
          ? tr(
              `Putaway complete: ${okCount} task(s) stowed (${diffCount} variance ticket(s) opened)`,
              `上架完成！共 ${okCount} 个任务已归位，其中 ${diffCount} 个已自动生成差异复核单`,
            )
          : tr(`Putaway complete: ${okCount} task(s) stowed`, `上架完成！共 ${okCount} 个任务已归位`),
      );
    } else {
      message.warning(
        tr(`Completed ${okCount}/${items.length}, failed ${errCount}`, `完成 ${okCount} / ${items.length}，失败 ${errCount}`),
      );
    }
    setItems([]);
    setLastStatus('idle');
    await reload();
    scanRef.current?.focus();
  };

  const doneCount = items.filter((i) => i.status === 'DONE').length;
  const pendingAssignCount = items.filter((i) => i.status === 'PENDING').length;
  const progress = items.length === 0 ? 0 : Math.round((doneCount / items.length) * 100);

  const alertMap: Record<string, 'success' | 'error' | 'warning' | 'info'> = {
    ok: 'success',
    error: 'error',
    dup: 'warning',
    idle: 'info',
  };

  const columns: V4Column<PutawayItem>[] = [
    {
      key: 'taskNo',
      title: tr('Task No', '任务号'),
      width: 145,
      mono: true,
      render: (r) => (
        <code className="v4-mono text-[12px] bg-v4-elevated border border-v4-border text-v4-heading px-2 py-0.5 rounded-[8px]">
          {r.taskNo}
        </code>
      ),
    },
    {
      key: 'sku',
      title: 'SKU',
      width: 120,
      mono: true,
      render: (r) => <span className="v4-mono font-semibold text-v4-ink">{r.sku}</span>,
    },
    {
      key: 'productName',
      title: tr('Product', '商品名称'),
      render: (r) => <span className="text-v4-ink">{r.productName}</span>,
    },
    {
      key: 'qty',
      title: tr('Plan', '计划数量'),
      width: 78,
      align: 'right',
      mono: true,
      render: (r) => <span className="v4-mono font-semibold text-v4-ink">{r.qty}</span>,
    },
    {
      key: 'actualQty',
      title: tr('Actual Qty / Variance', '实收数量 / 差异原因'),
      width: 195,
      render: (record) => {
        const diff = record.actualQty - record.qty;
        return (
          <div className="flex flex-col gap-1.5">
            <Space size={6}>
              <InputNumber
                size="small"
                min={0}
                precision={0}
                value={record.actualQty}
                onChange={(val) => handleActualQtyChange(record.key, val)}
                style={{ width: 76 }}
              />
              {diff !== 0 && (
                <V4StatusPill
                  showDot={false}
                  tone={diff > 0 ? 'primary' : 'red'}
                  label={<span className="v4-mono">{diff > 0 ? `+${diff}` : diff}</span>}
                />
              )}
            </Space>
            {diff !== 0 && (
              <Input
                size="small"
                placeholder={tr('Required: variance reason', '必填：差异原因')}
                maxLength={200}
                value={record.diffReason}
                onChange={(e) => handleDiffReasonChange(record.key, e.target.value)}
                status={!record.diffReason.trim() ? 'error' : undefined}
              />
            )}
          </div>
        );
      },
    },
    {
      key: 'recommendedLocationCode',
      title: tr('Suggested / Reserved Bin', '建议 / 预占库位'),
      width: 215,
      render: (record) => {
        const stillEmpty = locations.some((l) => l.id === record.recommendedLocationId);
        const adopted = record.actualLocationId === record.recommendedLocationId;
        const minsLeft = record.reservationExpiresAt
          ? Math.max(0, Math.ceil((new Date(record.reservationExpiresAt).getTime() - Date.now()) / 60_000))
          : null;
        return (
          <div className="flex flex-col gap-1">
            <Space size={6}>
              {record.recommendedLocationCode ? (
                <V4StatusPill
                  showDot={false}
                  tone={minsLeft !== null ? 'amber' : 'primary'}
                  label={
                    <span className="v4-mono">
                      {record.recommendedLocationCode}
                      {minsLeft !== null ? ` (${minsLeft}m)` : ''}
                    </span>
                  }
                />
              ) : (
                <span className="text-v4-muted">—</span>
              )}
              {!adopted && stillEmpty && record.recommendedLocationId && (
                <button
                  type="button"
                  className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-primary hover:underline cursor-pointer"
                  onClick={() => handleAssignLocation(record.key, record.recommendedLocationId!)}
                >
                  {tr('Apply', '采用')}
                </button>
              )}
              <button
                type="button"
                className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-amber hover:underline cursor-pointer"
                onClick={() => void handleReserveBin(record)}
              >
                {tr('Lock Bin', '锁位预占')}
              </button>
            </Space>
          </div>
        );
      },
    },
    {
      key: 'actualLocationCode',
      title: tr('Target Bin', '实际库位'),
      width: 175,
      render: (record) =>
        record.actualLocationCode ? (
          <V4StatusPill
            tone="green"
            label={<span className="v4-mono">{record.actualLocationCode}</span>}
          />
        ) : (
          <Select
            size="small"
            style={{ width: 155 }}
            placeholder={tr('Select bin', '选择库位')}
            onChange={(loc) => handleAssignLocation(record.key, loc)}
            showSearch
            optionFilterProp="children"
          >
            {locations.map((l) => (
              <Option key={l.id} value={l.id}>
                {l.code}
              </Option>
            ))}
          </Select>
        ),
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      width: 95,
      render: (r) =>
        r.status === 'DONE' ? (
          <V4StatusPill label={tr('Assigned', '已分配')} tone="green" />
        ) : (
          <V4StatusPill label={tr('Unassigned', '待分配')} tone="amber" />
        ),
    },
    {
      key: 'scannedAt',
      title: tr('Time', '扫描时间'),
      width: 85,
      mono: true,
      render: (r) => <span className="v4-mono text-[12px] text-v4-muted">{r.scannedAt}</span>,
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      <V4PageHeader
        title={tr('Putaway Bench', '上架管理工作台')}
        subtitle={tr(
          `Scan received SKUs and assign warehouse bins (${pendingTasks.length} pending tasks · ${locations.length} empty bins)`,
          `扫描入库商品 SKU，分配仓库库位完成上架（当前 ${pendingTasks.length} 个待上架任务，${locations.length} 个空库位）`,
        )}
        extra={
          <>
            <button
              type="button"
              onClick={() => navigate('/inbound/putaway/diff')}
              className="v4-btn-ghost"
            >
              <IconAlert size={15} />
              <span>{tr('Putaway Variances', '上架差异单')}</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/inbound/receiving')}
              className="v4-btn-ghost"
            >
              <IconChevronLeft size={15} />
              <span>{tr('Receiving Orders', '返回收货列表')}</span>
            </button>
          </>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-4 lg:sticky lg:top-4">
          <V4Card
            title={
              <span className="inline-flex items-center gap-2">
                <IconPda size={18} className="text-v4-primary" />
                <span>{tr('Scan Putaway', '扫码上架')}</span>
              </span>
            }
          >
            <div className="mb-4 rounded-[16px] bg-v4-elevated border border-v4-border p-3.5">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[13px] font-semibold text-v4-heading">
                  {tr('Quick Bin Mode', '快捷上架模式')}
                </span>
                <button
                  type="button"
                  onClick={() => setQuickMode(!quickMode)}
                  className={quickMode ? 'v4-btn-primary h-7 px-3 text-[11.5px]' : 'v4-btn-ghost h-7 px-3 text-[11.5px]'}
                >
                  {quickMode ? tr('Enabled', '已开启') : tr('Enable', '开启')}
                </button>
              </div>
              {quickMode && (
                <Select
                  style={{ width: '100%' }}
                  placeholder={tr('Select target bin', '选择目标库位')}
                  onChange={setSelectedLocationId}
                  value={selectedLocationId}
                  showSearch
                  optionFilterProp="children"
                >
                  {locations.map((l) => (
                    <Option key={l.id} value={l.id}>
                      <EnvironmentOutlined className="mr-1" />
                      {l.code}
                    </Option>
                  ))}
                </Select>
              )}
              <p className="text-[11.5px] text-v4-muted mt-2 mb-0">
                {quickMode
                  ? tr('Scanned items will auto-assign to the selected bin', '扫码后将自动分配到所选库位')
                  : tr('Enable to batch-assign scans to a single target bin', '开启后可批量分配同一库位')}
              </p>
            </div>

            <Input
              ref={scanRef}
              size="large"
              value={scanValue}
              onChange={(e) => setScanValue(e.target.value)}
              onPressEnter={() => handleScan(scanValue)}
              placeholder={tr('Scan SKU + Enter', '扫描商品 SKU / Enter 确认')}
              prefix={<ScanOutlined className="text-v4-primary" />}
              autoFocus
              allowClear
              className="v4-mono"
              style={{ fontSize: 15 }}
            />

            {lastStatus !== 'idle' && (
              <Alert className="mt-3" type={alertMap[lastStatus]} message={lastMsg} showIcon />
            )}

            <div className="my-5 grid grid-cols-2 gap-3">
              <div className="rounded-[16px] bg-v4-elevated border border-v4-border px-4 py-3 text-center">
                <div className="text-[11px] font-medium text-v4-muted">{tr('Staged Tasks', '已扫任务')}</div>
                <div className="mt-1 v4-mono text-[26px] font-bold text-v4-primary leading-tight">
                  {items.length}
                </div>
              </div>
              <div className="rounded-[16px] bg-v4-elevated border border-v4-border px-4 py-3 text-center">
                <div className="text-[11px] font-medium text-v4-muted">{tr('Assigned', '已分配')}</div>
                <div className="mt-1 v4-mono text-[26px] font-bold text-v4-green leading-tight">
                  {doneCount}
                </div>
              </div>
            </div>

            {items.length > 0 && (
              <Progress percent={progress} strokeColor="var(--primary)" className="mb-4" />
            )}

            <Button
              type="primary"
              size="large"
              block
              icon={<SaveOutlined />}
              loading={isSubmitting}
              onClick={handleSubmit}
              disabled={items.length === 0 || doneCount < items.length}
              style={{ height: 46 }}
            >
              {doneCount < items.length && items.length > 0
                ? tr(`${items.length - doneCount} item(s) awaiting bin`, `还有 ${items.length - doneCount} 件待分配`)
                : tr(`Submit Putaway (${doneCount})`, `提交上架 (${doneCount} 件)`)}
            </Button>
          </V4Card>
        </div>

        <div className="lg:col-span-8 flex flex-col gap-4">
          <V4Card
            title={
              <span className="inline-flex items-center gap-2">
                <IconWarehouse size={18} className="text-v4-primary" />
                <span>{tr('Staged Putaway Items', '待上架商品')}</span>
                {pendingAssignCount > 0 && (
                  <V4StatusPill
                    label={`${pendingAssignCount} ${tr('pending', '待分配')}`}
                    tone="amber"
                  />
                )}
              </span>
            }
            extra={
              items.length > 0 && (
                <button
                  type="button"
                  className="v4-btn-danger h-8 px-3 text-[12px]"
                  onClick={() => {
                    setItems([]);
                    setLastStatus('idle');
                  }}
                >
                  {tr('Clear All', '清空')}
                </button>
              )
            }
          >
            {items.length === 0 ? (
              <div className="text-center py-16 text-v4-muted">
                <div className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-v4-elevated text-v4-primary mb-3">
                  <IconWarehouse size={26} />
                </div>
                <p className="m-0 text-[13.5px] font-medium text-v4-ink">
                  {pendingTasks.length === 0
                    ? tr('No pending putaway tasks — complete receiving first', '当前无待上架任务，请先完成入库收货')
                    : tr(
                        `Scan a SKU to begin putaway (${pendingTasks.length} pending)`,
                        `请扫描 SKU 开始上架（${pendingTasks.length} 个待上架）`,
                      )}
                </p>
              </div>
            ) : (
              <V4DataTable<PutawayItem>
                columns={columns}
                dataSource={items}
                rowKey="key"
                pagination={false}
              />
            )}
          </V4Card>

          <V4Card className="py-3.5 px-5" noPadding>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] text-v4-muted">
              <V4StatusPill label={tr('Tips', '操作提示')} tone="primary" showDot={false} />
              <span>• {tr('Only EMPTY bins appear in the selector', '仅 EMPTY 状态库位会出现在选择列表')}</span>
              <span>
                •{' '}
                {tr(
                  'Suggested bins are prefilled automatically from putaway rules',
                  '“建议库位”由上架策略自动推荐，扫码后自动预填，可点“采用”快速分配',
                )}
              </span>
              <span>• {tr('Enable Quick Mode to stow multiple tasks into one bin', '开启快捷模式可批量上架到同一库位')}</span>
              <span>• {tr('All items require a target bin before submission', '所有商品分配库位后方可提交')}</span>
            </div>
          </V4Card>
        </div>
      </div>
    </div>
  );
};

export default PutawayWorkbench;
