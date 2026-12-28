import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Modal,
  Progress,
  Select,
  Space,
  Switch,
  Tag,
} from 'antd';
import type { InputRef } from 'antd';
import {
  CameraOutlined,
  CheckCircleOutlined,
  CloudDownloadOutlined,
  CloudSyncOutlined,
  DisconnectOutlined,
  ExclamationCircleOutlined,
  FastForwardOutlined,
  ScanOutlined,
  SoundOutlined,
  WarningOutlined,
  WifiOutlined,
} from '@ant-design/icons';
import request from '../../utils/request';
import { message, modal } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import { useAuthStore } from '../../store/auth';
import { V4Card, V4PageHeader, V4Segmented, V4StatusPill } from '../../components/v4';
import CameraBarcodeModal from '../../components/v4/CameraBarcodeModal';
import { parseGs1Barcode } from '../../utils/gs1Parser';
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
type CameraTarget = 'WAVE_BIN' | 'WAVE_SKU' | 'TARGET_ID' | 'LOCATION_CODE' | 'LEGACY_SKU' | null;

const PdaWorkbench: React.FC = () => {
  const { tr } = useI18n();
  const userId = useAuthStore((s) => s.userInfo?.id ?? null);
  const warehouseId = useAuthStore((s) => s.warehouseId ?? null);
  const [mode, setMode] = useState<PdaMode>('WAVE_PICK');
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [cameraTarget, setCameraTarget] = useState<CameraTarget>(null);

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
  const [deferredStepIds, setDeferredStepIds] = useState<string[]>([]);
  const [shortPickModalOpen, setShortPickModalOpen] = useState(false);
  const [shortPickReason, setShortPickReason] = useState('');
  const [reportingShortPick, setReportingShortPick] = useState(false);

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
  const [expiryDate, setExpiryDate] = useState('');
  const [receiveCondition, setReceiveCondition] = useState<'GOOD' | 'DAMAGED'>('GOOD');
  const [allowOverReceipt, setAllowOverReceipt] = useState<boolean>(false);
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
    setActiveBundle(null);
    setDeferredStepIds([]);
    void refreshLocalState();
    void loadOnlineLists();
    void triggerSync(false);
  }, [userId, warehouseId, refreshLocalState, loadOnlineLists, triggerSync]);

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
      if (navigator.onLine && !document.hidden) {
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

  // Derive active wave progress & current target step (honoring persisted short-picked orders & skipped stops)
  const waveStats = useMemo(() => {
    if (!activeBundle) {
      return { totalSteps: 0, doneSteps: 0, totalUnits: 0, doneUnits: 0, currentStep: null as PdaWaveStep | null, upcoming: [] as PdaWaveStep[] };
    }
    const shortOrderSet = new Set(activeBundle.shortPickedOrderIds ?? []);
    const activeSteps = activeBundle.steps.filter((s) => !shortOrderSet.has(s.outboundOrderId));
    const remainingRaw = activeSteps.filter(
      (s) => s.remainingQty - (s.localPickedQty ?? 0) > 0,
    );
    const deferredOrder = new Map(deferredStepIds.map((id, idx) => [id, idx]));
    const remainingSteps = [...remainingRaw].sort((a, b) => {
      const aDef = deferredOrder.has(a.stepId) ? 1 : 0;
      const bDef = deferredOrder.has(b.stepId) ? 1 : 0;
      if (aDef !== bDef) return aDef - bDef;
      if (aDef === 1) return (deferredOrder.get(a.stepId) ?? 0) - (deferredOrder.get(b.stepId) ?? 0);
      return 0;
    });
    const totalUnits = activeSteps.reduce((acc, s) => acc + s.remainingQty, 0);
    const doneUnits = activeSteps.reduce(
      (acc, s) => acc + Math.min(s.remainingQty, s.localPickedQty ?? 0),
      0,
    );
    return {
      totalSteps: activeSteps.length,
      doneSteps: activeSteps.length - remainingSteps.length,
      totalUnits,
      doneUnits,
      currentStep: remainingSteps[0] ?? null,
      upcoming: remainingSteps.slice(1, 5),
    };
  }, [activeBundle, deferredStepIds]);

  // ─── GS1-128 Helper & Camera Scan Handler ─────────────────────────────

  const applyGs1ToLegacyFields = useCallback(
    (rawVal: string): string => {
      const gs1 = parseGs1Barcode(rawVal);
      if (!gs1.isGs1) return rawVal;
      if (gs1.lotNo) setLotNo(gs1.lotNo);
      if (gs1.expiryDate) setExpiryDate(gs1.expiryDate);
      if (gs1.qty && gs1.qty > 0) setQty(gs1.qty);
      const tags = [
        gs1.gtin ? `GTIN ${gs1.gtin}` : null,
        gs1.lotNo ? `Lot ${gs1.lotNo}` : null,
        gs1.expiryDate ? `Exp ${gs1.expiryDate}` : null,
        gs1.qty ? `Qty ${gs1.qty}` : null,
      ].filter(Boolean);
      if (tags.length > 0) {
        message.info(tr(`GS1-128 parsed: ${tags.join(' · ')}`, `已解析 GS1-128：${tags.join(' · ')}`));
      }
      return gs1.primaryCode;
    },
    [tr],
  );

  const handleSkipCurrentBin = () => {
    const step = waveStats.currentStep;
    if (!step) return;
    setDeferredStepIds((prev) => [...prev.filter((id) => id !== step.stepId), step.stepId]);
    setBinConfirmed(null);
    setBinScan('');
    setSkuScan('');
    setScanBanner({
      type: 'info',
      text: tr(
        `Skipped bin ${step.locationCode} (${step.sku}) — moved to end of wave path.`,
        `已暂时跳过库位 ${step.locationCode}（${step.sku}），已顺延至本波次末尾。`,
      ),
    });
    setTimeout(() => binInputRef.current?.focus(), 40);
  };

  const handleSubmitShortPick = async () => {
    const step = waveStats.currentStep;
    if (!activeBundle || !step) return;
    setReportingShortPick(true);
    try {
      const reason =
        shortPickReason.trim() ||
        `PDA short-pick at ${step.locationCode} for ${step.sku} (remaining ${step.remainingQty - (step.localPickedQty ?? 0)})`;
      await enqueueOutboxAction({
        kind: 'SHORT_PICK',
        method: 'POST',
        url: `/outbound-orders/${encodeURIComponent(step.outboundOrderId)}/exception`,
        payload: {
          type: 'SHORT_PICK',
          locationCode: step.locationCode,
          reason,
        },
        summary: `ShortPick [${activeBundle.waveNo}] ${step.orderNo} · ${step.locationCode} · ${step.sku}`,
        waveId: activeBundle.waveId,
        stepId: step.stepId,
        outboundOrderId: step.outboundOrderId,
      });

      // PRD-403: Backend SHORT_PICK transitions the entire OutboundOrder to EXCEPTION and releases
      // all its allocations, so persist shortPickedOrderIds in IndexedDB to skip all remaining steps
      // of this order immediately and across page reloads.
      const prevShortOrders = activeBundle.shortPickedOrderIds ?? [];
      const nextShortOrders = prevShortOrders.includes(step.outboundOrderId)
        ? prevShortOrders
        : [...prevShortOrders, step.outboundOrderId];
      const skippedCount = activeBundle.steps.filter(
        (s) => s.outboundOrderId === step.outboundOrderId && s.remainingQty - (s.localPickedQty ?? 0) > 0,
      ).length;
      const updatedBundle: PdaWaveBundle = {
        ...activeBundle,
        shortPickedOrderIds: nextShortOrders,
      };
      await saveWaveBundle(updatedBundle);
      setActiveBundle(updatedBundle);

      setShortPickModalOpen(false);
      setShortPickReason('');
      setBinConfirmed(null);
      setBinScan('');
      setSkuScan('');
      playErrorBuzz(soundEnabled);
      setScanBanner({
        type: 'info',
        text: tr(
          `Short-pick reported for order ${step.orderNo} at ${step.locationCode} (${step.sku}) — bin frozen, spot cycle count triggered, and ${skippedCount} remaining stop(s) for this order skipped.`,
          `已上报订单 ${step.orderNo} 在库位 ${step.locationCode}（${step.sku}）缺货报缺：已冻结库位并触发抽盘，同时持久化跳过该异常单的其余 ${skippedCount} 个待拣步骤。`,
        ),
      });
      await refreshLocalState();
      if (navigator.onLine) {
        void triggerSync(false);
      }
      setTimeout(() => binInputRef.current?.focus(), 60);
    } finally {
      setReportingShortPick(false);
    }
  };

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

    const rawInput = skuScan.trim();
    if (!rawInput) return;

    // PRD-403: Parse GS1-128 FNC1 / parenthesized barcodes automatically
    const gs1 = parseGs1Barcode(rawInput);
    const rawCode = (gs1.isGs1 ? gs1.primaryCode : rawInput).trim().toUpperCase();

    // 0ms local multi-code dictionary lookup (SKU / Barcode / ExternalSkuId / GS1 GTIN)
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
    const requestedQty = gs1.isGs1 && gs1.qty ? gs1.qty : waveQty || 1;
    const pickQty = Math.min(Math.max(1, Math.round(requestedQty)), stepLeft);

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

    const shortOrderSet = new Set(updatedBundle.shortPickedOrderIds ?? []);
    const stepDoneNow = (step.localPickedQty ?? 0) + pickQty >= step.remainingQty;
    const waveAllDone = updatedBundle.steps
      .filter((s) => !shortOrderSet.has(s.outboundOrderId))
      .every((s) => (s.localPickedQty ?? 0) >= s.remainingQty);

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

  const handleLegacyModeSubmit = async (forceAllowOverReceipt?: boolean) => {
    setFeedback(null);
    const tid = targetId.trim();
    if (!tid) {
      playErrorBuzz(soundEnabled);
      message.warning(tr('Please scan order no or task no first', '请先扫描出库单号 / 任务号'));
      return;
    }

    // PRD-403: Parse GS1-128 on submit if operator scanned straight into SKU field without blurring
    const gs1 = parseGs1Barcode(sku.trim());
    const effectiveSku = (gs1.isGs1 ? gs1.primaryCode : sku).trim();
    const effectiveLot = (gs1.isGs1 && gs1.lotNo ? gs1.lotNo : lotNo).trim();
    const effectiveExpiry = (gs1.isGs1 && gs1.expiryDate ? gs1.expiryDate : expiryDate).trim();
    const effectiveQty = gs1.isGs1 && gs1.qty && qty === 1 ? gs1.qty : qty;
    if (gs1.isGs1) {
      setSku(effectiveSku);
      if (effectiveLot) setLotNo(effectiveLot);
      if (effectiveExpiry) setExpiryDate(effectiveExpiry);
    }

    let kind: PdaOutboxItem['kind'] = 'SINGLE_PICK';
    let method: 'POST' | 'PUT' = 'POST';
    let url = '';
    let payload: Record<string, unknown> = {};
    let summary = '';

    if (mode === 'SINGLE_PICK') {
      if (!locationCode.trim() || !effectiveSku) {
        playErrorBuzz(soundEnabled);
        message.warning(tr('Both bin barcode and SKU are required for picking', '拣货必须扫描库位条码与商品 SKU'));
        return;
      }
      kind = 'SINGLE_PICK';
      method = 'POST';
      url = `/outbound-orders/${encodeURIComponent(tid)}/pick`;
      payload = { sku: effectiveSku, qty: effectiveQty, locationCode: locationCode.trim() };
      summary = `Pick ${tid} · ${locationCode.trim()} · ${effectiveSku} × ${effectiveQty}`;
    } else if (mode === 'PUTAWAY') {
      if (!locationCode.trim()) {
        playErrorBuzz(soundEnabled);
        message.warning(tr('Please scan destination bin barcode', '请扫描目标库位条码'));
        return;
      }
      kind = 'PUTAWAY';
      method = 'PUT';
      url = `/putaway-tasks/${encodeURIComponent(tid)}/putaway`;
      payload = { locationId: locationCode.trim(), qty: effectiveQty };
      summary = `Putaway ${tid} → ${locationCode.trim()} × ${effectiveQty}`;
    } else if (mode === 'RECEIVE') {
      if (!effectiveSku) {
        playErrorBuzz(soundEnabled);
        message.warning(tr('Please scan product SKU for dock receiving', '收货必须扫描商品 SKU 条码'));
        return;
      }
      const overReceiptApproved = forceAllowOverReceipt ?? allowOverReceipt;
      kind = 'RECEIVE';
      method = 'POST';
      url = `/receiving-orders/${encodeURIComponent(tid)}/receive`;
      payload = {
        sku: effectiveSku,
        qty: effectiveQty,
        condition: receiveCondition,
        ...(effectiveLot ? { lotNo: effectiveLot } : {}),
        ...(effectiveExpiry ? { expiryDate: effectiveExpiry } : {}),
        allowOverReceipt: overReceiptApproved,
      };
      summary = `Receive ${tid} · ${effectiveSku} × ${effectiveQty} (${receiveCondition})${effectiveLot ? ` [${effectiveLot}]` : ''}${effectiveExpiry ? ` Exp:${effectiveExpiry}` : ''}`;
    } else if (mode === 'STOCK_COUNT') {
      if (!locationCode.trim() || !effectiveSku) {
        playErrorBuzz(soundEnabled);
        message.warning(tr('Both bin barcode and SKU are required for blind count', '盲盘必须扫描库位条码与商品 SKU'));
        return;
      }
      kind = 'STOCK_COUNT';
      method = 'POST';
      url = `/stock-counts/${encodeURIComponent(tid)}/pda-blind-count`;
      payload = {
        locationCode: locationCode.trim(),
        sku: effectiveSku,
        countedQty: effectiveQty,
        ...(effectiveLot ? { batchNo: effectiveLot } : {}),
      };
      summary = `BlindCount ${tid} · ${locationCode.trim()} · ${effectiveSku}${effectiveLot ? ` [${effectiveLot}]` : ''} = ${effectiveQty}`;
    } else {
      kind = 'REPLENISH';
      method = 'POST';
      url = `/replenishment/${encodeURIComponent(tid)}/execute`;
      payload = { movedQty: effectiveQty };
      summary = `Replenish ${tid} × ${effectiveQty}`;
    }

    setSubmitting(true);
    try {
      const queued = await enqueueOutboxAction({ kind, method, url, payload, summary });
      playSuccessBeep(soundEnabled);

      if (navigator.onLine) {
        const res = await flushPdaOutbox();
        const latestItems = await listOutboxItems();
        await refreshLocalState();
        // PRD-403: Check THIS exact queued.id in the outbox instead of aggregate res.syncedCount === 0,
        // so flushing an older PENDING item never masks a CONFLICT or over-receipt rejection on the new scan.
        const failedItem = latestItems.find((i) => i.id === queued.id && i.status === 'CONFLICT');
        const stillPending = latestItems.some((i) => i.id === queued.id && i.status === 'PENDING');
        if (failedItem) {
          playErrorBuzz(soundEnabled);
          const errText = String(failedItem.lastError ?? '');
          // PRD-403: Prompt explicit confirmation when receiving exceeds expectedQty instead of silently auto-allowing
          if (
            mode === 'RECEIVE' &&
            !forceAllowOverReceipt &&
            !allowOverReceipt &&
            /超收|over[- ]?receipt|exceed|超出预期/i.test(errText)
          ) {
            modal.confirm({
              title: tr('Over-Receipt Confirmation Required', '检测到超收，需二次确认'),
              content: tr(
                `${errText}. Confirm over-receipt for ${effectiveSku} × ${effectiveQty} on ${tid}? (Capture discrepancy photo on the Receiving Bench if required.)`,
                `${errText}。确认对收货单 ${tid} 执行超收入库（${effectiveSku} × ${effectiveQty}）吗？如需留证请在收货台补拍异常照片。`,
              ),
              okText: tr('Approve Over-Receipt', '确认超收入库'),
              cancelText: tr('Cancel', '取消'),
              onOk: async () => {
                await dismissConflictAction(failedItem.id);
                await refreshLocalState();
                await handleLegacyModeSubmit(true);
              },
            });
          } else {
            setFeedback({
              type: 'error',
              text: errText
                ? tr(`Rejected by server: ${errText}`, `服务端校验未通过：${errText}`)
                : tr(
                    'Action rejected by server — check the Conflict badge above for details.',
                    '服务端校验未通过，请点击右上角「异常待确认」查看详情。',
                  ),
            });
          }
        } else if (stillPending || res.pausedByNetwork) {
          setSku('');
          setFeedback({
            type: 'info',
            text: tr(
              `Saved offline (${summary}) — will auto-sync when Wi-Fi returns.`,
              `弱网已本地入队（${summary}），恢复 Wi-Fi 后将按幂等键自动同步。`,
            ),
          });
        } else {
          setSku('');
          setFeedback({
            type: 'success',
            text: tr(`Synced: ${summary}`, `提交成功：${summary}`),
          });
        }
      } else {
        setSku('');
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

  const handleCameraDetected = (rawCode: string) => {
    const target = cameraTarget;
    setCameraTarget(null);
    playSuccessBeep(soundEnabled);
    if (target === 'WAVE_BIN') {
      setBinScan(rawCode);
      setTimeout(() => binInputRef.current?.focus(), 40);
    } else if (target === 'WAVE_SKU') {
      setSkuScan(rawCode);
      setTimeout(() => skuInputRef.current?.focus(), 40);
    } else if (target === 'TARGET_ID') {
      setTargetId(rawCode);
    } else if (target === 'LOCATION_CODE') {
      setLocationCode(rawCode);
    } else if (target === 'LEGACY_SKU') {
      const primary = applyGs1ToLegacyFields(rawCode);
      setSku(primary);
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
                        suffix={
                          <Button
                            type="text"
                            size="small"
                            icon={<CameraOutlined />}
                            title={tr('Scan bin with camera', '摄像头扫库位')}
                            onClick={() => setCameraTarget('WAVE_BIN')}
                          />
                        }
                        placeholder={waveStats.currentStep.locationCode}
                        value={binScan}
                        onChange={(e) => setBinScan(e.target.value)}
                        onPressEnter={handleConfirmBinScan}
                        allowClear
                        className="v4-mono"
                      />
                    </div>

                    {/* Stage 2: Scan SKU / Barcode (supports GS1-128) */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-[12px] font-bold text-v4-heading">
                          {tr('Step B · Scan SKU / GS1-128 Barcode (Enter)', '步骤 B · 扫描商品条码 / GS1-128（回车确认）')}
                        </label>
                        <Input
                          ref={skuInputRef}
                          size="large"
                          prefix={<ScanOutlined />}
                          suffix={
                            <Button
                              type="text"
                              size="small"
                              icon={<CameraOutlined />}
                              title={tr('Scan SKU with camera', '摄像头扫商品')}
                              onClick={() => setCameraTarget('WAVE_SKU')}
                            />
                          }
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

                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        danger
                        icon={<WarningOutlined />}
                        onClick={() => {
                          setShortPickReason('');
                          setShortPickModalOpen(true);
                        }}
                      >
                        {tr('Report Short Pick', '缺货报缺并冻结库位')}
                      </Button>
                      <Button
                        icon={<FastForwardOutlined />}
                        onClick={handleSkipCurrentBin}
                      >
                        {tr('Skip to Next Bin', '跳过当前库位')}
                      </Button>
                    </div>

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
                  suffix={
                    <Button
                      type="text"
                      size="small"
                      icon={<CameraOutlined />}
                      title={tr('Scan with camera', '摄像头扫码')}
                      onClick={() => setCameraTarget('TARGET_ID')}
                    />
                  }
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
                    suffix={
                      <Button
                        type="text"
                        size="small"
                        icon={<CameraOutlined />}
                        title={tr('Scan bin with camera', '摄像头扫库位')}
                        onClick={() => setCameraTarget('LOCATION_CODE')}
                      />
                    }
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
                    {tr('Product SKU / GS1-128 Barcode', '商品 SKU / GS1-128 批次效期条码')}
                  </label>
                  <Input
                    size="large"
                    prefix={<ScanOutlined />}
                    suffix={
                      <Button
                        type="text"
                        size="small"
                        icon={<CameraOutlined />}
                        title={tr('Scan SKU/GS1 with camera', '摄像头扫 SKU / GS1-128')}
                        onClick={() => setCameraTarget('LEGACY_SKU')}
                      />
                    }
                    placeholder={tr('Scan SKU or GS1-128 e.g. (01)00614141123452(10)LOT99(17)271231', '扫描商品 SKU 或 GS1-128 复合条码（自动拆分批次/效期）')}
                    value={sku}
                    onChange={(e) => setSku(e.target.value)}
                    onBlur={(e) => {
                      const parsed = applyGs1ToLegacyFields(e.target.value);
                      if (parsed !== e.target.value) setSku(parsed);
                    }}
                    onPressEnter={() => void handleLegacyModeSubmit()}
                    allowClear
                    className="v4-mono"
                  />
                </div>
              )}

              {mode === 'RECEIVE' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="mb-1.5 block text-[12.5px] font-bold text-v4-heading">
                        {tr('Lot / Batch No', '批次号（AI 10 自动回填）')}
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
                        {tr('Expiry Date', '效期（AI 17 自动回填）')}
                      </label>
                      <Input
                        size="large"
                        placeholder="YYYY-MM-DD"
                        value={expiryDate}
                        onChange={(e) => setExpiryDate(e.target.value)}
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
                  <div className="flex items-center justify-between rounded-lg border border-v4-border px-3 py-2 text-[12px]">
                    <span className="text-v4-muted">
                      {tr(
                        'Over-Receipt Guard: Disabled by default — prompts confirmation when qty exceeds ASN.',
                        '防超收保护：默认关闭超收；如实际到货大于预期数量将弹窗确认。',
                      )}
                    </span>
                    <Space size={6}>
                      <span className="font-medium text-v4-ink">{tr('Allow Over-Receipt', '允许超收')}</span>
                      <Switch
                        size="small"
                        checked={allowOverReceipt}
                        onChange={(checked) => {
                          if (!checked) {
                            setAllowOverReceipt(false);
                            return;
                          }
                          modal.confirm({
                            title: tr('Enable Over-Receipt Mode?', '开启超收允许模式？'),
                            content: tr(
                              'Quantities exceeding expected ASN quantity will be accepted without blocking. Ensure physical count & photo evidence are verified.',
                              '开启后超出 ASN 预期数量的实收将直接入库，请确保已完成实物复核与到货拍照留证。',
                            ),
                            onOk: () => setAllowOverReceipt(true),
                          });
                        }}
                      />
                    </Space>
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

      {/* ─── Short-Pick Exception Modal ─────────────────────────────────── */}
      <Modal
        open={shortPickModalOpen}
        title={tr('Report Short Pick & Freeze Bin', '上报缺货报缺并冻结异常库位')}
        onCancel={() => setShortPickModalOpen(false)}
        onOk={() => void handleSubmitShortPick()}
        confirmLoading={reportingShortPick}
        okText={tr('Confirm Short Pick', '确认报缺并跳过')}
        okButtonProps={{ danger: true }}
      >
        {waveStats.currentStep && (
          <div className="space-y-3">
            <Alert
              type="warning"
              showIcon
              message={tr(
                `Order ${waveStats.currentStep.orderNo} · Bin ${waveStats.currentStep.locationCode} · SKU ${waveStats.currentStep.sku}`,
                `订单 ${waveStats.currentStep.orderNo} · 库位 ${waveStats.currentStep.locationCode} · 商品 ${waveStats.currentStep.sku}`,
              )}
              description={tr(
                'Reporting short pick freezes the suspect inventory bin (SHORT_PICK), releases order allocation, and triggers a SPOT cycle count task.',
                '提交缺货报缺将自动标记异常订单、冻结该库位库存（SHORT_PICK）并生成抽盘任务，随后自动切至下一库位。',
              )}
            />
            <Input.TextArea
              rows={3}
              value={shortPickReason}
              onChange={(e) => setShortPickReason(e.target.value)}
              placeholder={tr('Optional note (e.g. bin empty / damaged cartons)...', '备注（选填，如库位已空 / 外箱破损无法出货）…')}
            />
          </div>
        )}
      </Modal>

      {/* ─── Camera Barcode Scanner Modal (BarcodeDetector + ZXing) ─────── */}
      <CameraBarcodeModal
        open={cameraTarget !== null}
        onDetected={handleCameraDetected}
        onClose={() => setCameraTarget(null)}
      />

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
