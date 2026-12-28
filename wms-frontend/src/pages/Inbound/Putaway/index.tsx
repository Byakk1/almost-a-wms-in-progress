import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { Alert, Button, Input, InputNumber, Progress, Select, Space } from 'antd';
import { ScanOutlined, EnvironmentOutlined, SaveOutlined, PlusOutlined } from '@ant-design/icons';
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
  warehouseId?: string | null;
  warehouseCode?: string | null;
  sku: string;
  productName: string;
  qty: number;
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';
  receivingNo?: string | null;
  recommendedLocationId?: string | null;
  recommendedLocationCode?: string | null;
  reservedLocationId?: string | null;
  reservedLocationCode?: string | null;
  reservationExpiresAt?: string | null;
}

interface BackendLocation {
  id: string;
  code: string;
  warehouseId?: string | null;
  locationType?: string | null;
  status: 'EMPTY' | 'OCCUPIED' | 'RESERVED' | 'DISABLED';
}

interface PutawayItem {
  key: string;
  taskId: string;
  taskNo: string;
  warehouseId: string | null;
  warehouseCode: string | null;
  receivingNo: string | null;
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
  const [warehouseCodeById, setWarehouseCodeById] = useState<Record<string, string>>({});

  const reload = useCallback(async () => {
    try {
      const [tasksRes, locsRes, whRes]: any[] = await Promise.all([
        request.get('/putaway-tasks', { params: { status: 'PENDING', pageSize: 100 } }),
        request.get('/locations'),
        request.get('/warehouses').catch(() => ({ data: [] })),
      ]);
      setPendingTasks(Array.isArray(tasksRes?.data) ? tasksRes.data : []);
      const allLocs: BackendLocation[] = Array.isArray(locsRes?.data) ? locsRes.data : [];
      // Both EMPTY and OCCUPIED bins in the task's warehouse can receive putaway stock.
      setLocations(allLocs.filter((l) => l.status !== 'DISABLED' && l.status !== 'RESERVED'));
      const whMap: Record<string, string> = {};
      for (const w of Array.isArray(whRes?.data) ? whRes.data : []) {
        if (w?.id && w?.code) whMap[w.id] = w.code;
      }
      setWarehouseCodeById(whMap);
    } catch {
      // request.ts interceptor surfaces errors
    }
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => {
      void reload();
      scanRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(id);
  }, [reload]);

  const binsForTask = useCallback(
    (warehouseId?: string | null) => {
      if (!warehouseId) return locations;
      return locations.filter((l) => !l.warehouseId || l.warehouseId === warehouseId);
    },
    [locations],
  );

  const stageTasks = useCallback(
    (tasksToStage: BackendTask[], sourceTag: string) => {
      const existingIds = new Set(items.map((i) => i.taskId));
      const fresh = tasksToStage.filter((t) => !existingIds.has(t.id));
      if (fresh.length === 0) {
        setLastStatus('dup');
        setLastMsg(tr('Matching putaway task(s) are already staged', '匹配的上架任务已在待提交列表中'));
        return;
      }

      const nowStr = new Date().toLocaleTimeString('en-GB');
      const quickLoc =
        quickMode && selectedLocationId
          ? locations.find((l) => l.id === selectedLocationId) ?? null
          : null;

      const added: PutawayItem[] = fresh.map((task) => {
        const taskBins = binsForTask(task.warehouseId);
        // Only apply quick-mode bin when it belongs to the same warehouse as the task
        const validQuickLoc =
          quickLoc && (!task.warehouseId || !quickLoc.warehouseId || quickLoc.warehouseId === task.warehouseId)
            ? quickLoc
            : null;
        const preferredLocId = task.reservedLocationId ?? task.recommendedLocationId ?? null;
        const recLoc = !validQuickLoc && preferredLocId
          ? taskBins.find((l) => l.id === preferredLocId) ?? null
          : null;
        const fallbackSingleBin = !validQuickLoc && !recLoc && taskBins.length === 1 ? taskBins[0] : null;
        const assignedLoc = validQuickLoc ?? recLoc ?? fallbackSingleBin;

        return {
          key: `${task.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          taskId: task.id,
          taskNo: task.taskNo,
          warehouseId: task.warehouseId ?? null,
          warehouseCode: task.warehouseCode ?? (task.warehouseId ? warehouseCodeById[task.warehouseId] ?? null : null),
          receivingNo: task.receivingNo ?? null,
          barcode: sourceTag || task.sku,
          sku: task.sku,
          productName: task.productName,
          qty: task.qty,
          actualQty: task.qty,
          diffReason: '',
          recommendedLocationId: preferredLocId,
          recommendedLocationCode: task.reservedLocationCode ?? task.recommendedLocationCode ?? null,
          reservationExpiresAt: task.reservationExpiresAt ?? null,
          actualLocationCode: assignedLoc?.code ?? null,
          actualLocationId: assignedLoc?.id ?? null,
          status: assignedLoc ? 'DONE' : 'PENDING',
          scannedAt: nowStr,
        };
      });

      setItems((prev) => [...added, ...prev]);
      setLastStatus('ok');
      if (added.length === 1) {
        const it = added[0];
        setLastMsg(
          `${it.sku} (${it.productName}) × ${it.qty}${
            it.actualLocationCode ? ` → ${it.actualLocationCode}` : tr(' (select a bin)', '（请选择目标库位）')
          }`,
        );
      } else {
        setLastMsg(
          tr(`Staged ${added.length} putaway tasks`, `已载入 ${added.length} 个待上架任务`),
        );
      }
    },
    [items, quickMode, selectedLocationId, locations, binsForTask, warehouseCodeById, tr],
  );

  const handleScan = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const needle = trimmed.toLowerCase();

    // Match by SKU, receiving order number (IN-...), or putaway task number (PA-...)
    const matched = pendingTasks.filter(
      (t) =>
        (t.sku ?? '').toLowerCase() === needle ||
        (t.receivingNo ?? '').toLowerCase() === needle ||
        (t.taskNo ?? '').toLowerCase() === needle,
    );

    if (matched.length === 0) {
      setLastStatus('error');
      setLastMsg(
        tr(
          `No pending putaway task matched "${trimmed}" (supports SKU, Receiving #, or Task #)`,
          `未找到匹配「${trimmed}」的待上架任务（支持输入 SKU、收货单号或上架任务号）`,
        ),
      );
      message.error(tr(`No matching putaway task: ${trimmed}`, `未找到匹配任务：${trimmed}`));
      return;
    }

    stageTasks(matched, trimmed);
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

  const handleRemoveStaged = (itemKey: string) => {
    setItems((prev) => prev.filter((i) => i.key !== itemKey));
  };

  const handleSubmit = async () => {
    const pending = items.filter((i) => i.status === 'PENDING' || !i.actualLocationId);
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
    const succeededIds = new Set<string>();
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
        succeededIds.add(it.taskId);
        if (isDiff) diffCount += 1;
      } catch {
        errCount += 1;
      }
    }
    setIsSubmitting(false);
    if (succeededIds.size > 0) {
      // Optimistically remove completed tasks immediately so the queue updates with zero lag
      setPendingTasks((prev) => prev.filter((t) => !succeededIds.has(t.id)));
      setItems((prev) => prev.filter((i) => !succeededIds.has(i.taskId)));
    }
    if (errCount === 0) {
      setLastStatus('idle');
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
    await reload();
    scanRef.current?.focus();
  };

  const stagedTaskIds = useMemo(() => new Set(items.map((i) => i.taskId)), [items]);
  const unstagedPendingTasks = useMemo(
    () => pendingTasks.filter((t) => !stagedTaskIds.has(t.id)),
    [pendingTasks, stagedTaskIds],
  );

  const emptyBinCount = useMemo(
    () => locations.filter((l) => l.status === 'EMPTY').length,
    [locations],
  );

  const doneCount = items.filter((i) => i.status === 'DONE' && Boolean(i.actualLocationId)).length;
  const pendingAssignCount = items.length - doneCount;
  const progress = items.length === 0 ? 0 : Math.round((doneCount / items.length) * 100);

  const alertMap: Record<string, 'success' | 'error' | 'warning' | 'info'> = {
    ok: 'success',
    error: 'error',
    dup: 'warning',
    idle: 'info',
  };

  const queueColumns: V4Column<BackendTask>[] = [
    {
      key: 'taskNo',
      title: tr('Task / Receipt', '任务号 / 收货单'),
      width: 175,
      render: (r) => (
        <div className="flex flex-col gap-0.5">
          <span className="v4-mono text-[12px] font-semibold text-v4-heading">{r.taskNo}</span>
          {r.receivingNo && (
            <span className="v4-mono text-[11px] text-v4-muted">{r.receivingNo}</span>
          )}
        </div>
      ),
    },
    {
      key: 'warehouse',
      title: tr('Warehouse', '仓库'),
      width: 115,
      render: (r) => {
        const code = r.warehouseCode ?? (r.warehouseId ? warehouseCodeById[r.warehouseId] : null);
        return <span className="v4-mono text-[12px] text-v4-ink">{code || '—'}</span>;
      },
    },
    {
      key: 'sku',
      title: tr('SKU / Product', 'SKU / 商品'),
      render: (r) => (
        <div>
          <div className="v4-mono text-[12px] font-semibold text-v4-ink">{r.sku}</div>
          <div className="text-[11.5px] text-v4-muted">{r.productName}</div>
        </div>
      ),
    },
    {
      key: 'qty',
      title: tr('Qty', '数量'),
      width: 72,
      align: 'right',
      mono: true,
      render: (r) => <span className="v4-mono font-bold text-v4-heading">{r.qty}</span>,
    },
    {
      key: 'rec',
      title: tr('Suggested Bin', '建议库位'),
      width: 120,
      render: (r) =>
        r.recommendedLocationCode ? (
          <V4StatusPill showDot={false} tone="primary" label={<span className="v4-mono">{r.recommendedLocationCode}</span>} />
        ) : (
          <span className="text-v4-muted text-[12px]">—</span>
        ),
    },
    {
      key: 'action',
      title: tr('Action', '操作'),
      width: 110,
      align: 'right',
      render: (r) => (
        <Button
          size="small"
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => stageTasks([r], r.sku)}
        >
          {tr('Stage', '加入上架')}
        </Button>
      ),
    },
  ];

  const columns: V4Column<PutawayItem>[] = [
    {
      key: 'taskNo',
      title: tr('Task / Receipt', '任务号 / 收货单'),
      width: 165,
      render: (r) => (
        <div className="flex flex-col gap-0.5">
          <code className="v4-mono text-[12px] bg-v4-elevated border border-v4-border text-v4-heading px-2 py-0.5 rounded-[8px] w-fit">
            {r.taskNo}
          </code>
          <span className="v4-mono text-[11px] text-v4-muted">
            {[r.warehouseCode, r.receivingNo].filter(Boolean).join(' · ') || '—'}
          </span>
        </div>
      ),
    },
    {
      key: 'sku',
      title: tr('SKU / Product', 'SKU / 商品'),
      render: (r) => (
        <div>
          <div className="v4-mono font-semibold text-v4-ink">{r.sku}</div>
          <div className="text-[11.5px] text-v4-muted">{r.productName}</div>
        </div>
      ),
    },
    {
      key: 'qty',
      title: tr('Plan', '计划'),
      width: 66,
      align: 'right',
      mono: true,
      render: (r) => <span className="v4-mono font-semibold text-v4-ink">{r.qty}</span>,
    },
    {
      key: 'actualQty',
      title: tr('Actual Qty / Variance', '实收数量 / 差异原因'),
      width: 175,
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
                style={{ width: 72 }}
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
      title: tr('Suggested / Reserved', '建议 / 预占库位'),
      width: 175,
      render: (record) => {
        const taskBins = binsForTask(record.warehouseId);
        const recAvailable = taskBins.some((l) => l.id === record.recommendedLocationId);
        const adopted = record.actualLocationId === record.recommendedLocationId;
        const minsLeft = record.reservationExpiresAt
          ? Math.max(0, Math.ceil((new Date(record.reservationExpiresAt).getTime() - Date.now()) / 60_000))
          : null;
        return (
          <div className="flex flex-col gap-1">
            <Space size={6} wrap>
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
              {!adopted && recAvailable && record.recommendedLocationId && (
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
                {tr('Lock Bin', '锁位')}
              </button>
            </Space>
          </div>
        );
      },
    },
    {
      key: 'actualLocationCode',
      title: tr('Target Bin', '实际库位'),
      width: 195,
      render: (record) => {
        const taskBins = binsForTask(record.warehouseId);
        return (
          <Select
            size="small"
            style={{ width: 180 }}
            value={record.actualLocationId ?? undefined}
            placeholder={
              taskBins.length === 0
                ? tr('No bins in warehouse', '该仓暂无可用库位')
                : tr('Select target bin', '选择目标库位')
            }
            onChange={(loc) => handleAssignLocation(record.key, loc)}
            showSearch
            optionFilterProp="label"
            options={taskBins.map((l) => ({
              value: l.id,
              label: `${l.code} (${l.status === 'EMPTY' ? tr('Empty', '空位') : tr('Occupied', '在用')})`,
            }))}
          />
        );
      },
    },
    {
      key: 'action',
      title: tr('Action', '操作'),
      width: 72,
      align: 'right',
      render: (r) => (
        <button
          type="button"
          onClick={() => handleRemoveStaged(r.key)}
          className="border-0 bg-transparent p-0 text-[12px] font-medium text-v4-muted hover:text-red-500 cursor-pointer"
        >
          {tr('Remove', '移除')}
        </button>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      <V4PageHeader
        title={tr('Putaway Bench', '上架管理工作台')}
        subtitle={tr(
          `Scan or stage received tasks and assign warehouse bins (${pendingTasks.length} pending tasks · ${emptyBinCount} empty / ${locations.length} available bins)`,
          `扫描或点选待上架任务，分配同仓库位完成上架（当前 ${pendingTasks.length} 个待上架任务，${emptyBinCount} 个空库位 / 共 ${locations.length} 个可用库位）`,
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
        <div className="lg:col-span-4 min-w-0 lg:sticky lg:top-4">
          <V4Card
            title={
              <span className="inline-flex items-center gap-2">
                <IconPda size={18} className="text-v4-primary" />
                <span>{tr('Scan / Load Putaway', '扫码 / 载入上架')}</span>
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
                  placeholder={tr('Select target bin (same warehouse)', '选择目标库位（自动匹配同仓任务）')}
                  onChange={setSelectedLocationId}
                  value={selectedLocationId}
                  showSearch
                  optionFilterProp="children"
                >
                  {locations.map((l) => {
                    const whCode = l.warehouseId ? warehouseCodeById[l.warehouseId] : null;
                    return (
                      <Option key={l.id} value={l.id}>
                        <EnvironmentOutlined className="mr-1" />
                        {whCode ? `[${whCode}] ` : ''}
                        {l.code}
                      </Option>
                    );
                  })}
                </Select>
              )}
              <p className="text-[11.5px] text-v4-muted mt-2 mb-0">
                {quickMode
                  ? tr('Same-warehouse staged tasks will auto-assign to the selected bin', '载入同仓任务时将自动分配到所选库位')
                  : tr('Enable to batch-assign scans to a single target bin', '开启后可批量分配同一库位')}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <Input
                ref={scanRef}
                size="large"
                value={scanValue}
                onChange={(e) => setScanValue(e.target.value)}
                onPressEnter={() => handleScan(scanValue)}
                placeholder={tr('SKU / Receiving # / Task #', '输入 SKU / 收货单号 / 任务号')}
                prefix={<ScanOutlined className="text-v4-primary" />}
                autoFocus
                allowClear
                className="v4-mono flex-1"
                style={{ fontSize: 14 }}
              />
              <Button
                type="primary"
                size="large"
                disabled={!scanValue.trim()}
                onClick={() => handleScan(scanValue)}
              >
                {tr('Load', '载入')}
              </Button>
            </div>

            {lastStatus !== 'idle' && (
              <Alert className="mt-3" type={alertMap[lastStatus]} message={lastMsg} showIcon />
            )}

            <div className="my-5 grid grid-cols-2 gap-3">
              <div className="rounded-[16px] bg-v4-elevated border border-v4-border px-4 py-3 text-center">
                <div className="text-[11px] font-medium text-v4-muted">{tr('Staged Tasks', '已载入任务')}</div>
                <div className="mt-1 v4-mono text-[26px] font-bold text-v4-primary leading-tight">
                  {items.length}
                </div>
              </div>
              <div className="rounded-[16px] bg-v4-elevated border border-v4-border px-4 py-3 text-center">
                <div className="text-[11px] font-medium text-v4-muted">{tr('Assigned', '已选库位')}</div>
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
                ? tr(`${items.length - doneCount} item(s) awaiting bin`, `还有 ${items.length - doneCount} 件待选库位`)
                : tr(`Submit Putaway (${doneCount})`, `提交上架 (${doneCount} 件)`)}
            </Button>
          </V4Card>
        </div>

        <div className="lg:col-span-8 min-w-0 flex flex-col gap-4">
          {items.length > 0 && (
            <V4Card
              title={
                <span className="inline-flex items-center gap-2">
                  <IconWarehouse size={18} className="text-v4-primary" />
                  <span>{tr('Staged Putaway Items', '待提交上架明细')}</span>
                  {pendingAssignCount > 0 && (
                    <V4StatusPill
                      label={`${pendingAssignCount} ${tr('pending bin', '待选库位')}`}
                      tone="amber"
                    />
                  )}
                </span>
              }
              extra={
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
              }
            >
              <V4DataTable<PutawayItem>
                columns={columns}
                dataSource={items}
                rowKey="key"
                pagination={false}
              />
            </V4Card>
          )}

          <V4Card
            title={
              <span className="inline-flex items-center gap-2">
                <IconWarehouse size={18} className="text-v4-primary" />
                <span>{tr('Pending Putaway Queue', '待上架任务列表')}</span>
                <V4StatusPill
                  label={`${unstagedPendingTasks.length} ${tr('pending', '待处理')}`}
                  tone={unstagedPendingTasks.length > 0 ? 'primary' : 'neutral'}
                  showDot={false}
                />
              </span>
            }
            extra={
              unstagedPendingTasks.length > 0 && (
                <Button
                  type="primary"
                  size="small"
                  icon={<PlusOutlined />}
                  onClick={() => stageTasks(unstagedPendingTasks, 'BATCH')}
                >
                  {tr(`Stage All (${unstagedPendingTasks.length})`, `一键载入全部 (${unstagedPendingTasks.length})`)}
                </Button>
              )
            }
          >
            <V4DataTable<BackendTask>
              columns={queueColumns}
              dataSource={unstagedPendingTasks}
              rowKey="id"
              pagination={false}
              emptyText={
                pendingTasks.length === 0
                  ? tr('No pending putaway tasks — complete receiving first', '当前无待上架任务，请先在「收货管理」完成收货')
                  : tr('All pending tasks are staged above — select bins and click Submit Putaway', '全部待上架任务已载入上方列表，选择库位后点击左侧「提交上架」即可完成')
              }
            />
          </V4Card>

          <V4Card className="py-3.5 px-5" noPadding>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] text-v4-muted">
              <V4StatusPill label={tr('Tips', '操作提示')} tone="primary" showDot={false} />
              <span>
                •{' '}
                {tr(
                  'Click Stage directly on any task row, or scan/enter SKU, Receiving #, or Task # on the left',
                  '可直接点右侧列表的「加入上架 / 一键载入全部」，也可在左侧扫码或输入 SKU / 收货单号 / 任务号点「载入」',
                )}
              </span>
              <span>
                •{' '}
                {tr(
                  'Target bin selector automatically filters to active bins in the same warehouse',
                  '目标库位下拉框已自动按当前任务所属仓库过滤，支持空位与在用库位',
                )}
              </span>
            </div>
          </V4Card>
        </div>
      </div>
    </div>
  );
};

export default PutawayWorkbench;
