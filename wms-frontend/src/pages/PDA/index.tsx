import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Progress,
  Select,
  Space,
  Switch,
  Tag,
} from 'antd';
import type { InputRef } from 'antd';
import {
  CheckCircleOutlined,
  CloudDownloadOutlined,
  CloudSyncOutlined,
  DisconnectOutlined,
  ExclamationCircleOutlined,
  ScanOutlined,
  SoundOutlined,
  WifiOutlined,
} from '@ant-design/icons';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import { V4Card, V4PageHeader, V4Segmented, V4StatusPill } from '../../components/v4';
import { playErrorBuzz, playSuccessBeep, playWaveDoneChime } from './pdaFeedback';
import {
  deleteWaveBundle,
  enqueueOutboxAction,
  listCachedWaveBundles,
  listOutboxItems,
  saveWaveBundle,
  type PdaOutboxItem,
  type PdaWaveBundle,
  type PdaWaveStep,
} from './pdaOfflineDb';
import {
  dismissConflictAction,
  flushPdaOutbox,
  retryConflictAction,
} from './pdaSyncWorker';

type PdaMode = 'WAVE_PICK' | 'SINGLE_PICK' | 'PUTAWAY' | 'REPLENISH' | 'RECEIVE' | 'STOCK_COUNT';

const PdaWorkbench: React.FC = () => {
  const { tr } = useI18n();
  const [mode, setMode] = useState<PdaMode>('WAVE_PICK');
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);

  // Offline Queue & Sync state
  const [outboxItems, setOutboxItems] = useState<PdaOutboxItem[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [queueDrawerOpen, setQueueDrawerOpen] = useState(false);

  // Wave Guided Pick state
  const [waves, setWaves] = useState<Array<{ id: string; waveNo: string; status: string; orderCount?: number }>>([]);
  const [pickCarts, setPickCarts] = useState<Array<{ id: string; code: string; name: string; slotCount: number }>>([]);
  const [selectedWaveId, setSelectedWaveId] = useState<string | undefined>(undefined);
  const [selectedCartId, setSelectedCartId] = useState<string | undefined>(undefined);
  const [routing, setRouting] = useState<'S_SHAPE' | 'PICK_SEQ' | 'NEAREST'>('S_SHAPE');
  const [downloadingWave, setDownloadingWave] = useState(false);
  const [cachedBundles, setCachedBundles] = useState<PdaWaveBundle[]>([]);
  const [activeBundle, setActiveBundle] = useState<PdaWaveBundle | null>(null);

  // Active Wave step scanning inputs (2-stage: Bin -> SKU)
  const [binScan, setBinScan] = useState('');
  const [binConfirmed, setBinConfirmed] = useState<string | null>(null);
  const [skuScan, setSkuScan] = useState('');
  const [waveQty, setWaveQty] = useState<number>(1);
  const [scanBanner, setScanBanner] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const binInputRef = useRef<InputRef>(null);
  const skuInputRef = useRef<InputRef>(null);

  // Single-order / Putaway / Replenish / Receive / Blind Count state
  const [targetId, setTargetId] = useState('');
  const [locationCode, setLocationCode] = useState('');
  const [sku, setSku] = useState('');
  const [lotNo, setLotNo] = useState('');
  const [receiveCondition, setReceiveCondition] = useState<'GOOD' | 'DAMAGED'>('GOOD');
  const [qty, setQty] = useState<number>(1);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  const pendingItems = useMemo(() => outboxItems.filter((i) => i.status === 'PENDING'), [outboxItems]);
  const conflictItems = useMemo(() => outboxItems.filter((i) => i.status === 'CONFLICT'), [outboxItems]);

  const refreshLocalState = useCallback(async () => {
    try {
      const [items, bundles] = await Promise.all([listOutboxItems(), listCachedWaveBundles()]);
      setOutboxItems(items);
      setCachedBundles(bundles);
      setActiveBundle((prev) => {
        if (!prev) return bundles[0] ?? null;
        return bundles.find((b) => b.waveId === prev.waveId) ?? bundles[0] ?? null;
      });
    } catch {
      // IndexedDB unavailable in restricted mode
    }
  }, []);

  const triggerSync = useCallback(
    async (showToast = false) => {
      setSyncing(true);
      try {
        const res = await flushPdaOutbox();
        await refreshLocalState();
        if (showToast) {
          if (res.syncedCount > 0) {
            message.success(
              tr(
                `Synced ${res.syncedCount} offline actions`,
                `已同步 ${res.syncedCount} 条离线作业记录`,
              ),
            );
          } else if (res.pausedByNetwork) {
            message.warning(tr('Still offline — queue retained safely', '当前仍处于离线状态，队列已安全保留'));
          } else {
            message.info(tr('All pending actions are up to date', '离线队列已全部同步完成'));
          }
        }
        if (res.conflictCount > 0 && showToast) {
          message.warning(
            tr(
              `${res.conflictCount} conflict(s) require confirmation`,
              `有 ${res.conflictCount} 条业务冲突待确认（未阻塞其他任务）`,
            ),
          );
        }
      } finally {
        setSyncing(false);
      }
    },
    [refreshLocalState, tr],
  );

  const loadOnlineLists = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    try {
      const [wRes, cRes]: any[] = await Promise.all([
        request.get('/waves', { params: { status: 'RELEASED', pageSize: 50 }, silentError: true } as any).catch(() => ({ data: [] })),
        request.get('/warehouse-config/pick-carts', { silentError: true } as any).catch(() => ({ data: [] })),
      ]);
      setWaves(Array.isArray(wRes?.data) ? wRes.data : []);
      setPickCarts(Array.isArray(cRes?.data) ? cRes.data : []);
    } catch {
      // Offline — cached waves remain usable
    }
  }, []);

  useEffect(() => {
    void refreshLocalState();
    void loadOnlineLists();
    void triggerSync(false);
  }, [refreshLocalState, loadOnlineLists, triggerSync]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      void loadOnlineLists();
      void triggerSync(true);
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    const timer = window.setInterval(() => {
      if (navigator.onLine) {
        void triggerSync(false);
      }
    }, 15_000);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.clearInterval(timer);
    };
  }, [loadOnlineLists, triggerSync]);

  // ─── Wave Claim & IndexedDB Pre-Cache ─────────────────────────────────

  const handleDownloadWaveBundle = async () => {
    if (!selectedWaveId) {
      message.warning(tr('Please select a released wave first', '请先选择待拣波次'));
      return;
    }
    setDownloadingWave(true);
    try {
      const res: any = await request.get(`/waves/${selectedWaveId}/pda-bundle`, {
        params: { routing, pickCartId: selectedCartId || undefined },
      });
      const bundle: PdaWaveBundle | undefined = res?.data;
      if (!bundle) return;
      await saveWaveBundle(bundle);
      setActiveBundle(bundle);
      setBinScan('');
      setBinConfirmed(null);
      setSkuScan('');
      setWaveQty(1);
      setScanBanner({
        type: 'info',
        text: tr(
          `Wave ${bundle.waveNo} cached offline (${bundle.steps.length} stops, ${bundle.totalRemainingUnits} pcs). Ready to pick even without Wi-Fi.`,
          `波次 ${bundle.waveNo} 已整包预缓存至本地（${bundle.steps.length} 个拣货点，共 ${bundle.totalRemainingUnits} 件），断网亦可流畅作业。`,
        ),
      });
      await refreshLocalState();
      playSuccessBeep(soundEnabled);
      setTimeout(() => binInputRef.current?.focus(), 60);
    } finally {
      setDownloadingWave(false);
    }
  };

  // Derive active wave progress & current target step
  const waveStats = useMemo(() => {
    if (!activeBundle) {
      return { totalSteps: 0, doneSteps: 0, totalUnits: 0, doneUnits: 0, currentStep: null as PdaWaveStep | null, upcoming: [] as PdaWaveStep[] };
    }
    const remainingSteps = activeBundle.steps.filter(
      (s) => s.remainingQty - (s.localPickedQty ?? 0) > 0,
    );
    const totalUnits = activeBundle.steps.reduce((acc, s) => acc + s.remainingQty, 0);
    const doneUnits = activeBundle.steps.reduce(
      (acc, s) => acc + Math.min(s.remainingQty, s.localPickedQty ?? 0),
      0,
    );
    return {
      totalSteps: activeBundle.steps.length,
      doneSteps: activeBundle.steps.length - remainingSteps.length,
      totalUnits,
      doneUnits,
      currentStep: remainingSteps[0] ?? null,
      upcoming: remainingSteps.slice(1, 5),
    };
  }, [activeBundle]);

  // ─── 0ms Local Bin Verification ───────────────────────────────────────

  const handleConfirmBinScan = () => {
    const step = waveStats.currentStep;
    if (!step) return;
    const scanned = binScan.trim().toUpperCase();
    if (!scanned) return;

    const validBins = new Set([
      step.locationCode.trim().toUpperCase(),
      ...step.alternateLocationCodes.map((c) => c.trim().toUpperCase()),
    ]);

    if (!validBins.has(scanned)) {
      playErrorBuzz(soundEnabled);
      setScanBanner({
        type: 'error',
        text: tr(
          `WRONG BIN! Scanned "${scanned}", expected "${step.locationCode}"`,
          `库位错误！扫入「${scanned}」，应前往「${step.locationCode}」`,
        ),
      });
      setBinScan('');
      binInputRef.current?.focus();
      return;
    }

    playSuccessBeep(soundEnabled);
    setBinConfirmed(scanned);
    setScanBanner({
      type: 'success',
      text: tr(
        `Bin ${scanned} verified! Now scan SKU ${step.sku} and place in Cart Slot ${step.cartSlotLabel}`,
        `库位 ${scanned} 校验通过！请扫描商品 ${step.sku} 并放入拣货车 ${step.cartSlotLabel} 格`,
      ),
    });
    setTimeout(() => skuInputRef.current?.focus(), 40);
  };

  // ─── 0ms Local SKU / Barcode Verification + Idempotent Outbox Queue ───

  const handleConfirmSkuScan = async () => {
    const step = waveStats.currentStep;
    if (!activeBundle || !step) return;

    const activeBin = binConfirmed || binScan.trim().toUpperCase();
    if (!activeBin) {
      playErrorBuzz(soundEnabled);
      setScanBanner({ type: 'error', text: tr('Scan target bin barcode first', '请先扫描目标库位条码') });
      binInputRef.current?.focus();
      return;
    }

    const rawCode = skuScan.trim().toUpperCase();
    if (!rawCode) return;

    // 0ms local multi-code dictionary lookup (SKU / Barcode / ExternalSkuId)
    const dictHit = activeBundle.barcodeDict[rawCode];
    const resolvedSku = dictHit?.sku ?? rawCode;
    const expectedSku = step.sku.trim().toUpperCase();

    if (resolvedSku.trim().toUpperCase() !== expectedSku) {
      playErrorBuzz(soundEnabled);
      setScanBanner({
        type: 'error',
        text: tr(
          `WRONG ITEM! Scanned "${rawCode}" (${dictHit?.sku ?? 'Unknown'}), expected "${step.sku}"`,
          `商品条码错误！扫入「${rawCode}」（${dictHit?.sku ?? '未识别'}），应拣「${step.sku}」`,
        ),
      });
      setSkuScan('');
      skuInputRef.current?.focus();
      return;
    }

    const stepLeft = step.remainingQty - (step.localPickedQty ?? 0);
    const pickQty = Math.min(Math.max(1, Math.round(waveQty || 1)), stepLeft);

    // 1. Enqueue idempotent action into IndexedDB FIRST (0ms local durability!)
    await enqueueOutboxAction({
      kind: 'WAVE_PICK',
      method: 'POST',
      url: `/outbound-orders/${encodeURIComponent(step.outboundOrderId)}/pick`,
      payload: {
        sku: step.sku,
        qty: pickQty,
        locationCode: activeBin,
      },
      summary: `[${activeBundle.waveNo}] ${step.orderNo} (${step.cartSlotLabel}) · ${activeBin} · ${step.sku} × ${pickQty}`,
      waveId: activeBundle.waveId,
      stepId: step.stepId,
    });

    // 2. Advance local cached wave bundle state immediately
    const updatedBundle: PdaWaveBundle = {
      ...activeBundle,
      steps: activeBundle.steps.map((s) =>
        s.stepId === step.stepId
          ? { ...s, localPickedQty: (s.localPickedQty ?? 0) + pickQty }
          : s,
      ),
    };
    await saveWaveBundle(updatedBundle);
    setActiveBundle(updatedBundle);
    setSkuScan('');
    setWaveQty(1);

    const stepDoneNow = (step.localPickedQty ?? 0) + pickQty >= step.remainingQty;
    const waveAllDone = updatedBundle.steps.every(
      (s) => (s.localPickedQty ?? 0) >= s.remainingQty,
    );

    if (waveAllDone) {
      playWaveDoneChime(soundEnabled);
      setBinConfirmed(null);
      setBinScan('');
      setScanBanner({
        type: 'success',
        text: tr(
          `Wave ${activeBundle.waveNo} picking 100% complete! Put into ${step.cartSlotLabel} and push cart to packing wall.`,
          `波次 ${activeBundle.waveNo} 已全部拣货完成！请将最后 ${pickQty} 件放入 ${step.cartSlotLabel} 格并推至复核打包台。`,
        ),
      });
    } else if (stepDoneNow) {
      playSuccessBeep(soundEnabled);
      setBinConfirmed(null);
      setBinScan('');
      setScanBanner({
        type: 'success',
        text: tr(
          `Picked ${step.sku} × ${pickQty} -> Cart ${step.cartSlotLabel}. Advancing to next bin!`,
          `已拣 ${step.sku} × ${pickQty} 放入 ${step.cartSlotLabel} 格，自动切换至下一目标库位！`,
        ),
      });
      setTimeout(() => binInputRef.current?.focus(), 40);
    } else {
      playSuccessBeep(soundEnabled);
      const stillLeft = stepLeft - pickQty;
      setScanBanner({
        type: 'success',
        text: tr(
          `Picked ${pickQty} -> Cart ${step.cartSlotLabel} (${stillLeft} more at ${activeBin})`,
          `已拣 ${pickQty} 件放入 ${step.cartSlotLabel} 格（当前库位 ${activeBin} 还需 ${stillLeft} 件）`,
        ),
      });
      setTimeout(() => skuInputRef.current?.focus(), 40);
    }

    await refreshLocalState();
    // 3. Fire-and-forget background sync (if online, syncs immediately; if offline, stays safely queued)
    if (navigator.onLine) {
      void triggerSync(false);
    }
  };

  // ─── Single Pick / Putaway / Replenish (Offline-Queue Backed) ─────────

  const handleLegacyModeSubmit = async () => {
    setFeedback(null);
    const tid = targetId.trim();
    if (!tid) {
      playErrorBuzz(soundEnabled);
      message.warning(tr('Please scan order no or task no first', '请先扫描出库单号 / 任务号'));
      return;
    }

    let kind: PdaOutboxItem['kind'] = 'SINGLE_PICK';
    let method: 'POST' | 'PUT' = 'POST';
    let url = '';
    let payload: Record<string, unknown> = {};
    let summary = '';

    if (mode === 'SINGLE_PICK') {
      if (!locationCode.trim() || !sku.trim()) {
        playErrorBuzz(soundEnabled);
        message.warning(tr('Both bin barcode and SKU are required for picking', '拣货必须扫描库位条码与商品 SKU'));
        return;
      }
      kind = 'SINGLE_PICK';
      method = 'POST';
      url = `/outbound-orders/${encodeURIComponent(tid)}/pick`;
      payload = { sku: sku.trim(), qty, locationCode: locationCode.trim() };
      summary = `Pick ${tid} · ${locationCode.trim()} · ${sku.trim()} × ${qty}`;
    } else if (mode === 'PUTAWAY') {
      if (!locationCode.trim()) {
        playErrorBuzz(soundEnabled);
        message.warning(tr('Please scan destination bin barcode', '请扫描目标库位条码'));
        return;
      }
      kind = 'PUTAWAY';
      method = 'PUT';
      url = `/putaway-tasks/${encodeURIComponent(tid)}/putaway`;
      payload = { locationId: locationCode.trim(), qty };
      summary = `Putaway ${tid} → ${locationCode.trim()} × ${qty}`;
    } else if (mode === 'RECEIVE') {
      if (!sku.trim()) {
        playErrorBuzz(soundEnabled);
        message.warning(tr('Please scan product SKU for dock receiving', '收货必须扫描商品 SKU 条码'));
        return;
      }
      kind = 'RECEIVE';
      method = 'POST';
      url = `/receiving-orders/${encodeURIComponent(tid)}/receive`;
      payload = {
        sku: sku.trim(),
        qty,
        condition: receiveCondition,
        ...(lotNo.trim() ? { lotNo: lotNo.trim() } : {}),
        allowOverReceipt: true,
      };
      summary = `Receive ${tid} · ${sku.trim()} × ${qty} (${receiveCondition})`;
    } else if (mode === 'STOCK_COUNT') {
      if (!locationCode.trim() || !sku.trim()) {
        playErrorBuzz(soundEnabled);
        message.warning(tr('Both bin barcode and SKU are required for blind count', '盲盘必须扫描库位条码与商品 SKU'));
        return;
      }
      kind = 'STOCK_COUNT';
      method = 'POST';
      url = `/stock-counts/${encodeURIComponent(tid)}/pda-blind-count`;
      payload = {
        locationCode: locationCode.trim(),
        sku: sku.trim(),
        countedQty: qty,
        ...(lotNo.trim() ? { batchNo: lotNo.trim() } : {}),
      };
      summary = `BlindCount ${tid} · ${locationCode.trim()} · ${sku.trim()}${lotNo.trim() ? ` [${lotNo.trim()}]` : ''} = ${qty}`;
    } else {
      kind = 'REPLENISH';
      method = 'POST';
      url = `/replenishment/${encodeURIComponent(tid)}/execute`;
      payload = { movedQty: qty };
      summary = `Replenish ${tid} × ${qty}`;
    }

    setSubmitting(true);
    try {
      await enqueueOutboxAction({ kind, method, url, payload, summary });
      playSuccessBeep(soundEnabled);
      setSku('');

      if (navigator.onLine) {
        const res = await flushPdaOutbox();
        await refreshLocalState();
        if (res.conflictCount > 0 && res.syncedCount === 0) {
          playErrorBuzz(soundEnabled);
          setFeedback({
            type: 'error',
            text: tr(
              'Action rejected by server — check the Conflict badge above for details.',
              '服务端校验未通过，请点击右上角「异常待确认」查看详情。',
            ),
          });
        } else if (res.pausedByNetwork) {
          setFeedback({
            type: 'info',
            text: tr(
              `Saved offline (${summary}) — will auto-sync when Wi-Fi returns.`,
              `弱网已本地入队（${summary}），恢复 Wi-Fi 后将按幂等键自动同步。`,
            ),
          });
        } else {
          setFeedback({
            type: 'success',
            text: tr(`Synced: ${summary}`, `提交成功：${summary}`),
          });
        }
      } else {
        await refreshLocalState();
        setFeedback({
          type: 'info',
          text: tr(
            `Offline queued (${summary}) — will auto-sync when Wi-Fi returns.`,
            `离线已缓存（${summary}），恢复网络后自动幂等重放。`,
          ),
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <V4PageHeader
        title={tr('PDA 2.0 · Offline PWA Handheld Workbench', 'PDA 2.0 · 离线弱网移动作业台')}
        subtitle={tr(
          'IndexedDB wave pre-cache, S-shape aisle guidance, 0ms local barcode verification & idempotent offline replay',
          '支持波次整包离线预缓存、S 型动线引导、0ms 本地条码声光防呆与断网幂等队列重放',
        )}
        extra={
          <Space wrap size={8}>
            <V4StatusPill
              label={
                <span className="inline-flex items-center gap-1">
                  {isOnline ? <WifiOutlined /> : <DisconnectOutlined />}
                  {isOnline ? tr('Online', '在线') : tr('Offline Mode', '离线作业')}
                </span>
              }
              tone={isOnline ? 'green' : 'amber'}
              showDot={false}
            />
            <Button
              size="small"
              icon={<CloudSyncOutlined spin={syncing} />}
              onClick={() => void triggerSync(true)}
            >
              {tr(`Queue (${pendingItems.length})`, `待同步 (${pendingItems.length})`)}
            </Button>
            <Badge count={conflictItems.length} size="small">
              <Button
                size="small"
                danger={conflictItems.length > 0}
                icon={<ExclamationCircleOutlined />}
                onClick={() => setQueueDrawerOpen(true)}
              >
                {tr('Conflicts / Queue', '异常待确认 / 队列')}
              </Button>
            </Badge>
            <Space size={4} className="text-[12px] text-v4-muted">
              <SoundOutlined />
              <Switch size="small" checked={soundEnabled} onChange={setSoundEnabled} />
            </Space>
          </Space>
        }
      />

      <div className="mx-auto max-w-[640px] space-y-4">
        <div className="flex justify-center overflow-x-auto">
          <V4Segmented<PdaMode>
            value={mode}
            onChange={(v) => {
              setMode(v);
              setFeedback(null);
            }}
            options={[
              { value: 'WAVE_PICK', label: tr('Wave Pick', '波次拣货') },
              { value: 'SINGLE_PICK', label: tr('Single Pick', '单据拣货') },
              { value: 'RECEIVE', label: tr('Dock Receive', '离线收货') },
              { value: 'PUTAWAY', label: tr('Putaway', '扫码上架') },
              { value: 'REPLENISH', label: tr('Replenish', '执行补货') },
              { value: 'STOCK_COUNT', label: tr('Blind Count', '离线盲盘') },
            ]}
          />
        </div>

        {/* ─── Mode 1: Wave Guided Offline Picking ─────────────────────── */}
        {mode === 'WAVE_PICK' && (
          <div className="space-y-4">
            <V4Card
              title={tr('1. Claim Wave & Pre-Cache to PDA', '1. 领取波次并离线整包预缓存')}
              subtitle={tr(
                'Download wave tasks + barcode dictionary in Wi-Fi zone before entering metal racking aisles',
                '在 Wi-Fi 信号区领取波次并缓存至 IndexedDB，进入金属货架死角亦可 0 毫秒离线扫码',
              )}
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Select
                  placeholder={tr('Select RELEASED Wave', '选择已发放波次')}
                  value={selectedWaveId}
                  onChange={setSelectedWaveId}
                  options={waves.map((w) => ({
                    value: w.id,
                    label: `${w.waveNo} (${w.orderCount ?? 0} ${tr('orders', '单')})`,
                  }))}
                />
                <Select
                  allowClear
                  placeholder={tr('Bind Pick Cart (Optional)', '绑定拣货车（可选）')}
                  value={selectedCartId}
                  onChange={setSelectedCartId}
                  options={pickCarts.map((c) => ({
                    value: c.id,
                    label: `${c.code} · ${c.name} (${c.slotCount} ${tr('slots', '格')})`,
                  }))}
                />
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <Select
                  size="small"
                  style={{ width: 190 }}
                  value={routing}
                  onChange={setRouting}
                  options={[
                    { value: 'S_SHAPE', label: tr('S-Shape Aisle Path', 'S 型蛇形动线（推荐）') },
                    { value: 'PICK_SEQ', label: tr('Location pickSeq', '按库位 pickSeq 顺序') },
                    { value: 'NEAREST', label: tr('Nearest Neighbor', '最近邻贪心路径') },
                  ]}
                />
                <Button
                  type="primary"
                  icon={<CloudDownloadOutlined />}
                  loading={downloadingWave}
                  disabled={!isOnline}
                  onClick={() => void handleDownloadWaveBundle()}
                >
                  {tr('Claim & Cache Offline', '领取并离线缓存')}
                </Button>
              </div>

              {cachedBundles.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-v4-border pt-3 text-[12px]">
                  <span className="text-v4-muted">{tr('Cached on PDA:', '本机已缓存波次：')}</span>
                  {cachedBundles.map((b) => (
                    <Tag
                      key={b.waveId}
                      color={activeBundle?.waveId === b.waveId ? 'blue' : 'default'}
                      className="cursor-pointer"
                      closable
                      onClick={() => {
                        setActiveBundle(b);
                        setBinConfirmed(null);
                        setBinScan('');
                        setSkuScan('');
                      }}
                      onClose={(e) => {
                        e.preventDefault();
                        void deleteWaveBundle(b.waveId).then(() => refreshLocalState());
                      }}
                    >
                      {b.waveNo} ({b.steps.length})
                    </Tag>
                  ))}
                </div>
              )}
            </V4Card>

            {activeBundle ? (
              <V4Card
                title={
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="v4-mono font-bold">{activeBundle.waveNo}</span>
                    <Tag color="purple">{activeBundle.routing}</Tag>
                    {activeBundle.pickCart && (
                      <Tag color="cyan">
                        {activeBundle.pickCart.code} ({activeBundle.pickCart.slotCount} {tr('slots', '格')})
                      </Tag>
                    )}
                  </div>
                }
                extra={
                  <span className="v4-mono text-[12px] text-v4-muted">
                    {waveStats.doneUnits}/{waveStats.totalUnits} pcs ({waveStats.doneSteps}/{waveStats.totalSteps} stops)
                  </span>
                }
              >
                <Progress
                  percent={
                    waveStats.totalUnits > 0
                      ? Math.round((waveStats.doneUnits / waveStats.totalUnits) * 100)
                      : 100
                  }
                  status={waveStats.currentStep ? 'active' : 'success'}
                  className="mb-4"
                />

                {scanBanner && (
                  <Alert
                    type={scanBanner.type}
                    showIcon
                    message={scanBanner.text}
                    className="mb-4"
                  />
                )}

                {!waveStats.currentStep ? (
                  <div className="py-6 text-center space-y-2">
                    <CheckCircleOutlined className="text-4xl text-emerald-500" />
                    <div className="text-base font-bold text-v4-heading">
                      {tr('All wave items picked!', '本波次所有待拣明细已全部拣齐！')}
                    </div>
                    <div className="text-[12.5px] text-v4-muted">
                      {pendingItems.length > 0
                        ? tr(
                            `${pendingItems.length} offline scan(s) queued — will finish syncing automatically when online.`,
                            `尚有 ${pendingItems.length} 条离线记录待回传，恢复 Wi-Fi 后将自动完成同步。`,
                          )
                        : tr('All picks synced with server.', '全部拣货记录已与服务器同步一致。')}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {/* Giant High-Contrast Guided Banner */}
                    <div className="rounded-xl border-2 border-v4-primary/40 bg-v4-elevated p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-[11px] uppercase tracking-wider text-v4-muted">
                            {tr('TARGET BIN', '当前目标库位')}
                          </div>
                          <div className="v4-mono text-3xl font-extrabold text-v4-heading">
                            {waveStats.currentStep.locationCode}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-[11px] uppercase tracking-wider text-v4-muted">
                            {tr('PUT INTO CART SLOT', '放入拣货车格口')}
                          </div>
                          <div className="v4-mono text-3xl font-extrabold text-amber-500">
                            {waveStats.currentStep.cartSlotLabel}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-v4-border pt-3">
                        <div>
                          <div className="v4-mono text-lg font-bold text-v4-ink">
                            {waveStats.currentStep.sku}
                          </div>
                          <div className="text-[12.5px] text-v4-muted">
                            {waveStats.currentStep.productName} · {waveStats.currentStep.orderNo}
                          </div>
                          {waveStats.currentStep.barcode && (
                            <div className="v4-mono text-[11px] text-v4-muted">
                              Barcode: {waveStats.currentStep.barcode}
                            </div>
                          )}
                        </div>
                        <div className="text-right">
                          <div className="text-[11px] text-v4-muted">{tr('REMAINING', '本库位待拣')}</div>
                          <div className="v4-mono text-2xl font-extrabold text-v4-primary">
                            {waveStats.currentStep.remainingQty - (waveStats.currentStep.localPickedQty ?? 0)}{' '}
                            <span className="text-xs font-normal text-v4-muted">pcs</span>
                          </div>
                        </div>
                      </div>

                      {waveStats.currentStep.alternateLocationCodes.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-v4-muted">
                          <span>{tr('Backup healthy bins:', '可替换健康库位：')}</span>
                          {waveStats.currentStep.alternateLocationCodes.map((c) => (
                            <Tag key={c} className="v4-mono">
                              {c}
                            </Tag>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Stage 1: Scan Bin */}
                    <div>
                      <label className="mb-1 block text-[12px] font-bold text-v4-heading">
                        {tr('Step A · Scan Bin Barcode (Enter)', '步骤 A · 扫描库位条码（回车 0ms 本地校验）')}
                        {binConfirmed && (
                          <Tag color="green" className="ml-2">
                            {tr('Verified', '已核验')}: {binConfirmed}
                          </Tag>
                        )}
                      </label>
                      <Input
                        ref={binInputRef}
                        size="large"
                        prefix={<ScanOutlined />}
                        placeholder={waveStats.currentStep.locationCode}
                        value={binScan}
                        onChange={(e) => setBinScan(e.target.value)}
                        onPressEnter={handleConfirmBinScan}
                        allowClear
                        className="v4-mono"
                      />
                    </div>

                    {/* Stage 2: Scan SKU / Barcode */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-[12px] font-bold text-v4-heading">
                          {tr('Step B · Scan SKU / Barcode (Enter)', '步骤 B · 扫描商品条码 / SKU（回车确认）')}
                        </label>
                        <Input
                          ref={skuInputRef}
                          size="large"
                          prefix={<ScanOutlined />}
                          placeholder={waveStats.currentStep.barcode || waveStats.currentStep.sku}
                          value={skuScan}
                          onChange={(e) => setSkuScan(e.target.value)}
                          onPressEnter={() => void handleConfirmSkuScan()}
                          allowClear
                          className="v4-mono"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[12px] font-bold text-v4-heading">
                          {tr('Qty', '本次数量')}
                        </label>
                        <InputNumber
                          size="large"
                          min={1}
                          max={Math.max(
                            1,
                            waveStats.currentStep.remainingQty - (waveStats.currentStep.localPickedQty ?? 0),
                          )}
                          precision={0}
                          value={waveQty}
                          onChange={(v) => setWaveQty(Number(v || 1))}
                          style={{ width: '100%' }}
                        />
                      </div>
                    </div>

                    <Button
                      type="primary"
                      size="large"
                      block
                      icon={<CheckCircleOutlined />}
                      onClick={() => void handleConfirmSkuScan()}
                      style={{ height: 48, fontSize: 15 }}
                    >
                      {tr('Confirm Pick (Works Offline)', '确认拣货放入格口（支持断网秒录）')}
                    </Button>

                    {waveStats.upcoming.length > 0 && (
                      <div className="border-t border-v4-border pt-3">
                        <div className="mb-1.5 text-[12px] font-semibold text-v4-muted">
                          {tr('Next Stops Along Aisle', '后续动线预告')}
                        </div>
                        <div className="space-y-1.5">
                          {waveStats.upcoming.map((u) => (
                            <div
                              key={u.stepId}
                              className="flex items-center justify-between rounded-lg bg-v4-elevated/60 px-3 py-1.5 text-[12px]"
                            >
                              <span className="v4-mono font-semibold">{u.locationCode}</span>
                              <span className="v4-mono text-v4-muted">{u.sku}</span>
                              <span>
                                × {u.remainingQty - (u.localPickedQty ?? 0)} →{' '}
                                <strong className="text-amber-600">{u.cartSlotLabel}</strong>
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </V4Card>
            ) : (
              <V4Card>
                <Empty
                  description={tr(
                    'Select a released wave above to pre-cache its S-shape pick path for offline scanning',
                    '请在上方选择已发放波次并点击「领取并离线缓存」以开始 S 型动线拣货',
                  )}
                />
              </V4Card>
            )}
          </div>
        )}

        {/* ─── Modes 2/3/4: Single Pick, Putaway & Replenish (Offline-Safe) ── */}
        {mode !== 'WAVE_PICK' && (
          <V4Card className="space-y-4">
            <div className="space-y-4">
              <div>
                <label className="mb-1.5 block text-[12.5px] font-bold text-v4-heading">
                  {mode === 'SINGLE_PICK'
                    ? tr('Outbound Order No (or ID)', '出库单号（或 ID）')
                    : mode === 'PUTAWAY'
                      ? tr('Putaway Task No (or ID)', '上架任务号（或 ID）')
                      : mode === 'RECEIVE'
                        ? tr('Receiving Order No (or ID)', '收货单号（或 ID）')
                        : mode === 'STOCK_COUNT'
                          ? tr('Stock Count No (or ID)', '盘点单号（或 ID）')
                          : tr('Replenishment Task No (or ID)', '补货任务号（或 ID）')}
                </label>
                <Input
                  size="large"
                  prefix={<ScanOutlined />}
                  placeholder={
                    mode === 'SINGLE_PICK'
                      ? tr('Scan order no, e.g. OB-261218-0001', '扫描出库单号，如 OB-261218-0001')
                      : mode === 'PUTAWAY'
                        ? tr('Scan putaway task no, e.g. PT-261218-0001', '扫描上架任务号，如 PT-261218-0001')
                        : mode === 'RECEIVE'
                          ? tr('Scan receiving order no, e.g. RC-261221-0001', '扫描收货单号，如 RC-261221-0001')
                          : mode === 'STOCK_COUNT'
                            ? tr('Scan stock count no, e.g. SC-261221-0001', '扫描盘点单号，如 SC-261221-0001')
                            : tr('Scan replenishment task no, e.g. RP-261218-0001', '扫描补货任务号，如 RP-261218-0001')
                  }
                  value={targetId}
                  onChange={(e) => setTargetId(e.target.value)}
                  allowClear
                  className="v4-mono"
                />
              </div>

              {mode === 'STOCK_COUNT' && (
                <Alert
                  type="info"
                  showIcon
                  message={tr(
                    'Blind Count Mode: System book quantity is hidden. Scan bin + SKU and enter physical count (offline queued if Wi-Fi drops).',
                    '盲盘模式：系统账面数已隐藏，请扫描库位 + SKU 并录入实盘数量（货架断网自动本地排队）。',
                  )}
                />
              )}

              {mode !== 'REPLENISH' && mode !== 'RECEIVE' && (
                <div>
                  <label className="mb-1.5 block text-[12.5px] font-bold text-v4-heading">
                    {mode === 'SINGLE_PICK'
                      ? tr('Bin Barcode Confirmation (Required)', '复核库位条码（强制校验）')
                      : mode === 'STOCK_COUNT'
                        ? tr('Counted Bin Barcode (Required)', '盘点库位条码（必填）')
                        : tr('Target Bin Barcode', '目标库位条码')}
                  </label>
                  <Input
                    size="large"
                    prefix={<ScanOutlined />}
                    placeholder={tr('Scan bin code e.g. A-01-01', '扫描库位编码，如 A-01-01')}
                    value={locationCode}
                    onChange={(e) => setLocationCode(e.target.value)}
                    allowClear
                    className="v4-mono"
                  />
                </div>
              )}

              {(mode === 'SINGLE_PICK' || mode === 'RECEIVE' || mode === 'STOCK_COUNT') && (
                <div>
                  <label className="mb-1.5 block text-[12.5px] font-bold text-v4-heading">
                    {tr('Product SKU Barcode', '商品 SKU 条码')}
                  </label>
                  <Input
                    size="large"
                    prefix={<ScanOutlined />}
                    placeholder={tr('Scan product SKU', '扫描商品 SKU')}
                    value={sku}
                    onChange={(e) => setSku(e.target.value)}
                    onPressEnter={() => void handleLegacyModeSubmit()}
                    allowClear
                    className="v4-mono"
                  />
                </div>
              )}

              {mode === 'RECEIVE' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1.5 block text-[12.5px] font-bold text-v4-heading">
                      {tr('Lot / Batch No (Optional)', '批次号（选填）')}
                    </label>
                    <Input
                      size="large"
                      placeholder="LOT-2026-12"
                      value={lotNo}
                      onChange={(e) => setLotNo(e.target.value)}
                      className="v4-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-[12.5px] font-bold text-v4-heading">
                      {tr('Item Condition', '收货品相')}
                    </label>
                    <Select
                      size="large"
                      value={receiveCondition}
                      onChange={(v) => setReceiveCondition(v)}
                      style={{ width: '100%' }}
                      options={[
                        { value: 'GOOD', label: tr('Good (Sellable)', '良品 (GOOD)') },
                        { value: 'DAMAGED', label: tr('Damaged (Quarantine)', '破损隔离 (DAMAGED)') },
                      ]}
                    />
                  </div>
                </div>
              )}

              {mode === 'STOCK_COUNT' && (
                <div>
                  <label className="mb-1.5 block text-[12.5px] font-bold text-v4-heading">
                    {tr('Batch / Lot No (Optional — required for mixed-lot bins)', '批次号（选填，多批次混放库位必填）')}
                  </label>
                  <Input
                    size="large"
                    placeholder="LOT-2026-12"
                    value={lotNo}
                    onChange={(e) => setLotNo(e.target.value)}
                    allowClear
                    className="v4-mono"
                  />
                </div>
              )}

              <div>
                <label className="mb-1.5 block text-[12.5px] font-bold text-v4-heading">
                  {mode === 'STOCK_COUNT' ? tr('Physical Counted Qty (0 allowed)', '实盘数量（支持 0）') : tr('Quantity', '作业数量')}
                </label>
                <InputNumber
                  size="large"
                  min={mode === 'STOCK_COUNT' ? 0 : 1}
                  precision={0}
                  value={qty}
                  onChange={(v) => setQty(Number(v ?? (mode === 'STOCK_COUNT' ? 0 : 1)))}
                  style={{ width: '100%' }}
                />
              </div>

              {feedback && <Alert type={feedback.type} showIcon message={feedback.text} />}

              <Button
                type="primary"
                size="large"
                block
                icon={<CheckCircleOutlined />}
                loading={submitting}
                onClick={() => void handleLegacyModeSubmit()}
                style={{ height: 48, fontSize: 15 }}
              >
                {tr('Confirm Scan Submission (Offline Queue Enabled)', '确认提交扫码作业（断网自动缓存）')}
              </Button>
            </div>
          </V4Card>
        )}
      </div>

      {/* ─── Offline Queue & Non-Blocking Conflict Drawer ────────────────── */}
      <Drawer
        title={tr(
          `Offline Queue (${pendingItems.length} pending · ${conflictItems.length} conflicts)`,
          `离线回放队列（待同步 ${pendingItems.length} · 异常待确认 ${conflictItems.length}）`,
        )}
        open={queueDrawerOpen}
        onClose={() => setQueueDrawerOpen(false)}
        width="min(480px, 100vw)"
        extra={
          <Button
            type="primary"
            size="small"
            icon={<CloudSyncOutlined spin={syncing} />}
            onClick={() => void triggerSync(true)}
          >
            {tr('Flush Now', '立即重放')}
          </Button>
        }
      >
        <div className="space-y-4">
          {conflictItems.length > 0 && (
            <div className="space-y-2">
              <div className="text-[13px] font-bold text-rose-500">
                {tr('Business Conflicts (Isolated · Non-Blocking)', '业务冲突异常待确认（已隔离，未阻塞其他同步）')}
              </div>
              {conflictItems.map((it) => (
                <div
                  key={it.id}
                  className="rounded-lg border border-rose-300 bg-rose-50/70 p-3 space-y-2 dark:border-rose-800 dark:bg-rose-950/30"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Tag color="red">HTTP {it.httpStatus ?? 'ERR'}</Tag>
                    <span className="v4-mono text-[11px] text-v4-muted">{it.id.slice(0, 18)}</span>
                  </div>
                  <div className="text-[12.5px] font-semibold">{it.summary}</div>
                  <div className="text-[12px] text-rose-600">{it.lastError}</div>
                  <Space>
                    <Button
                      size="small"
                      type="primary"
                      onClick={async () => {
                        await retryConflictAction(it.id);
                        await refreshLocalState();
                      }}
                    >
                      {tr('Retry', '重试')}
                    </Button>
                    <Button
                      size="small"
                      danger
                      onClick={async () => {
                        await dismissConflictAction(it.id);
                        await refreshLocalState();
                      }}
                    >
                      {tr('Dismiss', '忽略清除')}
                    </Button>
                  </Space>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-2">
            <div className="text-[13px] font-bold text-v4-heading">
              {tr('Pending FIFO Outbox Actions', '待同步 FIFO 幂等指令')}
            </div>
            {pendingItems.length === 0 ? (
              <Empty description={tr('No pending offline actions', '暂无待同步离线记录')} />
            ) : (
              pendingItems.map((it) => (
                <div key={it.id} className="rounded-lg border border-v4-border p-3 space-y-1">
                  <div className="flex items-center justify-between">
                    <Tag color="gold">{it.kind}</Tag>
                    <span className="v4-mono text-[11px] text-v4-muted">
                      Key: {it.id.slice(0, 16)}… · {tr('tries', '重试')} {it.attempts}
                    </span>
                  </div>
                  <div className="text-[12.5px] font-medium">{it.summary}</div>
                  {it.lastError && <div className="text-[11px] text-amber-600">{it.lastError}</div>}
                </div>
              ))
            )}
          </div>
        </div>
      </Drawer>
    </div>
  );
};

export default PdaWorkbench;
