import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Empty, Input, InputNumber, Modal, Popconfirm, Progress, Segmented, Select, Switch, Tag } from 'antd';
import { ScanOutlined, SaveOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import request from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  EvidenceUploader,
  V4PageHeader,
  V4Card,
  V4DataTable,
  V4StatusPill,
  IconChevronLeft,
  IconPda,
  IconInbound,
  type V4Column,
} from '../../../components/v4';

interface ReceivingItem {
  id: string;
  expectedQty: number | null;
  receivedQty: number;
  overReceivedQty?: number;
  damagedQty?: number;
  isUnplanned?: boolean;
  lotNo?: string | null;
  expiryDate?: string | null;
  product: {
    id: string;
    sku: string;
    name: string;
    barcode: string | null;
    hasSerialNumber?: boolean;
    isLotControlled?: boolean;
    isExpiryControlled?: boolean;
  };
}

interface ReceivingOrder {
  id: string;
  receivingNo: string;
  warehouseId: string;
  customerId: string;
  blindReceipt?: boolean;
  discrepancyStatus?: string;
  status: string;
  customer?: { name: string } | null;
  items: ReceivingItem[];
}

interface OrderOption {
  id: string;
  receivingNo: string;
  status: string;
  warehouseCode?: string | null;
  warehouseName?: string | null;
  customerName?: string | null;
  customer?: { name: string } | null;
}

const SCANNABLE = ['CHECKING', 'RECEIVING'];

const ReceivingWorkbench: React.FC = () => {
  const { tr } = useI18n();
  const navigate = useNavigate();
  const scanRef = useRef<any>(null);
  const canReceive = useCan('receiving.receive');

  const [options, setOptions] = useState<OrderOption[]>([]);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [orderId, setOrderId] = useState<string>();
  const [order, setOrder] = useState<ReceivingOrder | null>(null);
  const [scanValue, setScanValue] = useState('');
  const [scanQty, setScanQty] = useState<number>(1);
  const [receivingBusy, setReceivingBusy] = useState(false);
  const [lastStatus, setLastStatus] = useState<'idle' | 'ok' | 'error' | 'warn'>('idle');
  const [lastMsg, setLastMsg] = useState('');
  const busyRef = useRef(false);
  const [completing, setCompleting] = useState(false);
  const [allowOverReceipt, setAllowOverReceipt] = useState(false);
  const [allowUnplanned, setAllowUnplanned] = useState(false);
  const [condition, setCondition] = useState<'GOOD' | 'DAMAGED'>('GOOD');
  const [lotNoInput, setLotNoInput] = useState('');
  const [expiryDateInput, setExpiryDateInput] = useState('');
  const [createdCases, setCreatedCases] = useState<Array<{ caseNo: string; type: string; title: string }>>([]);
  const [snTarget, setSnTarget] = useState<ReceivingItem | null>(null);
  const [snInput, setSnInput] = useState('');

  const loadOptions = useCallback(async () => {
    setOptionsLoading(true);
    try {
      const results = await Promise.all(
        SCANNABLE.map((s) =>
          request.get('/receiving-orders', { params: { status: s, pageSize: 100 } }).catch(() => null),
        ),
      );
      const merged = results.flatMap((r: any) => r?.data ?? []);
      setOptions(merged);
    } catch {
      // request.ts interceptor surfaces errors
    } finally {
      setOptionsLoading(false);
    }
  }, []);

  const loadOrder = useCallback(async (id: string) => {
    try {
      const res: any = await request.get(`/receiving-orders/${id}`);
      setOrder(res?.data ?? null);
    } catch {
      setOrder(null);
    }
  }, []);

  useEffect(() => {
    loadOptions();
    scanRef.current?.focus();
  }, [loadOptions]);

  useEffect(() => {
    if (orderId) loadOrder(orderId);
    else setOrder(null);
  }, [orderId, loadOrder]);

  const loadedId = order?.id;
  useEffect(() => {
    if (loadedId) scanRef.current?.focus();
  }, [loadedId]);

  const handleScan = async (val: string, qtyOverride?: number) => {
    const v = val.trim();
    if (!v) return;
    if (!order) {
      setLastStatus('error');
      setLastMsg(tr('Please select a receiving order first', '请先选择一张收货单'));
      setScanValue('');
      return;
    }

    const needle = v.toLowerCase();
    const hit = order.items.find(
      (i) =>
        i.product.sku.toLowerCase() === needle ||
        (i.product.barcode && i.product.barcode.toLowerCase() === needle),
    );
    if (!hit && !allowUnplanned) {
      setLastStatus('error');
      setLastMsg(tr(`No matching product on this order: ${v}`, `该收货单中没有匹配的商品：${v}`));
      message.error(tr('Barcode/SKU not on this receiving order', '条码/SKU 不在本收货单内'));
      setScanValue('');
      return;
    }

    if (hit?.product.hasSerialNumber) {
      setScanValue('');
      setSnInput('');
      setSnTarget(hit);
      return;
    }

    const effectiveQty = Math.max(1, Math.trunc(Number(qtyOverride ?? scanQty) || 1));
    const scanSku = hit ? hit.product.sku : v;
    const scanLabel = hit ? `${hit.product.name} (${hit.product.sku})` : v;

    if (busyRef.current) {
      setLastStatus('error');
      setLastMsg(tr(`Previous scan still processing, please rescan: ${v}`, `上一次扫描还在处理，请重新扫描：${v}`));
      setScanValue('');
      return;
    }
    busyRef.current = true;
    setReceivingBusy(true);
    setScanValue('');
    try {
      const res: any = await request.post(`/receiving-orders/${order.id}/receive`, {
        sku: scanSku,
        qty: effectiveQty,
        condition,
        allowOverReceipt,
        allowUnplanned,
        ...(lotNoInput.trim() ? { lotNo: lotNoInput.trim() } : {}),
        ...(expiryDateInput.trim() ? { expiryDate: expiryDateInput.trim() } : {}),
      });
      const overAdded = Number(res?.data?.overScannedQty ?? 0);
      const isExpiredLot = Boolean(res?.data?.isExpired);
      const isDamagedScan = condition === 'DAMAGED';
      const isUnplannedScan = Boolean(res?.data?.isUnplanned);
      setLastStatus(isDamagedScan || isUnplannedScan || overAdded > 0 || isExpiredLot ? 'warn' : 'ok');
      setLastMsg(
        isDamagedScan
          ? tr(
              `${scanSku} +${effectiveQty} logged as DAMAGED quarantine`,
              `${scanLabel} +${effectiveQty} 已登记为破损隔离（不入可售）`,
            )
          : isUnplannedScan
            ? tr(
                `${scanSku} +${effectiveQty} logged as UNPLANNED SKU quarantine`,
                `${scanLabel} +${effectiveQty} 已按未预报商品记入隔离暂存`,
              )
            : isExpiredLot
              ? tr(
                  `${scanSku} +${effectiveQty} flagged EXPIRED/short-shelf-life quarantine`,
                  `${scanLabel} +${effectiveQty} 效期不足/过期，已标记转入隔离上架`,
                )
              : overAdded > 0
                ? tr(
                    `${scanSku} +${effectiveQty} routed to over-receipt quarantine`,
                    `${scanLabel} +${effectiveQty} 已记入柔性超收暂存`,
                  )
                : `${scanLabel} +${effectiveQty}`,
      );
      await loadOrder(order.id);
    } catch {
      setLastStatus('warn');
      setLastMsg(tr(`${scanSku} scan failed — check notice`, `${scanSku} 收货未成功，请查看提示`));
    } finally {
      busyRef.current = false;
      setReceivingBusy(false);
      scanRef.current?.focus();
    }
  };

  const handleSubmitSnReceive = async () => {
    if (!order || !snTarget) return;
    const sn = snInput.trim();
    if (!sn) {
      message.warning(tr('Please scan or enter a unique serial number', '请扫描或输入唯一序列号'));
      return;
    }
    busyRef.current = true;
    try {
      await request.post(`/receiving-orders/${order.id}/receive`, {
        sku: snTarget.product.sku,
        qty: 1,
        serialNos: [sn],
        allowOverReceipt,
        ...(lotNoInput.trim() ? { lotNo: lotNoInput.trim() } : {}),
        ...(expiryDateInput.trim() ? { expiryDate: expiryDateInput.trim() } : {}),
      });
      setLastStatus('ok');
      setLastMsg(`${snTarget.product.sku} +1 (SN: ${sn})`);
      setSnTarget(null);
      setSnInput('');
      await loadOrder(order.id);
    } catch {
      setLastStatus('warn');
      setLastMsg(tr(`SN scan failed for ${snTarget.product.sku}`, `${snTarget.product.sku} 序列号收货失败`));
    } finally {
      busyRef.current = false;
      scanRef.current?.focus();
    }
  };

  const handleComplete = async () => {
    if (!order) return;
    setCompleting(true);
    try {
      const res: any = await request.post(`/receiving-orders/${order.id}/complete`);
      const cases = Array.isArray(res?.data?.createdExceptionCases) ? res.data.createdExceptionCases : [];
      setCreatedCases(cases);
      if (cases.length > 0) {
        message.warning(
          tr(
            `Receiving ${order.receivingNo} completed with ${cases.length} auto-opened variance claim(s)`,
            `收货单 ${order.receivingNo} 已完成，系统已自动立案 ${cases.length} 条少收/超收异常工单`,
          ),
        );
      } else {
        message.success(tr(`Receiving order ${order.receivingNo} completed`, `收货单 ${order.receivingNo} 已完成收货`));
      }
      await Promise.all([loadOptions(), loadOrder(order.id)]);
    } catch {
      // request.ts interceptor surfaces errors
    } finally {
      setCompleting(false);
    }
  };

  const isBlindMasked = Boolean(order?.items.some((i) => i.expectedQty === null));
  const totalExpected = order?.items.reduce((s, i) => s + (i.expectedQty ?? 0), 0) ?? 0;
  const totalReceived = order?.items.reduce((s, i) => s + i.receivedQty, 0) ?? 0;
  const totalOverReceived = order?.items.reduce((s, i) => s + (i.overReceivedQty ?? 0), 0) ?? 0;
  const totalDamaged = order?.items.reduce((s, i) => s + (i.damagedQty ?? 0), 0) ?? 0;
  const totalCounted = totalReceived + totalOverReceived + totalDamaged;
  const allReceived =
    !!order &&
    !isBlindMasked &&
    order.items.length > 0 &&
    order.items.every((i) => i.receivedQty >= (i.expectedQty ?? 0));

  const alertType: Record<string, 'success' | 'error' | 'warning'> = {
    ok: 'success',
    error: 'error',
    warn: 'warning',
    idle: 'success',
  };

  const columns: V4Column<ReceivingItem>[] = [
    {
      key: 'sku',
      title: 'SKU',
      width: 155,
      mono: true,
      render: (r) => (
        <code className="v4-mono text-[12px] bg-v4-elevated border border-v4-border text-v4-heading px-2 py-0.5 rounded-[8px]">
          {r.product.sku}
        </code>
      ),
    },
    {
      key: 'name',
      title: tr('Product', '商品名称'),
      render: (r) => <span className="font-medium text-v4-ink">{r.product.name}</span>,
    },
    {
      key: 'barcode',
      title: tr('Barcode', '条码'),
      width: 145,
      mono: true,
      render: (r) => <span className="v4-mono text-[12px] text-v4-muted">{r.product.barcode || '—'}</span>,
    },
    {
      key: 'expectedQty',
      title: tr('Expected', '预期'),
      width: 78,
      align: 'right',
      mono: true,
      render: (r) => (
        <span className="v4-mono text-v4-ink">
          {r.expectedQty === null ? tr('Blind', '盲收') : r.expectedQty}
        </span>
      ),
    },
    {
      key: 'receivedQty',
      title: tr('Good', '良品'),
      width: 72,
      align: 'right',
      mono: true,
      render: (r) => <span className="v4-mono font-bold text-v4-primary">{r.receivedQty}</span>,
    },
    {
      key: 'damagedQty',
      title: tr('Damaged', '破损'),
      width: 72,
      align: 'right',
      mono: true,
      render: (r) =>
        (r.damagedQty ?? 0) > 0 ? (
          <Tag color="red" className="v4-mono font-semibold">
            {r.damagedQty}
          </Tag>
        ) : (
          <span className="v4-mono text-v4-muted">0</span>
        ),
    },
    {
      key: 'overReceivedQty',
      title: tr('Over/Unplanned', '超收/未预报'),
      width: 108,
      align: 'right',
      mono: true,
      render: (r) =>
        (r.overReceivedQty ?? 0) > 0 ? (
          <Tag color={r.isUnplanned ? 'purple' : 'orange'} className="v4-mono font-semibold">
            +{r.overReceivedQty}
          </Tag>
        ) : (
          <span className="v4-mono text-v4-muted">0</span>
        ),
    },
    {
      key: 'progress',
      title: tr('Progress', '进度'),
      width: 145,
      render: (r) =>
        r.expectedQty === null ? (
          <Tag color="blue">{tr('Blind Count', '盲盘中')}</Tag>
        ) : (
          <Progress
            percent={r.expectedQty ? Math.round((r.receivedQty / r.expectedQty) * 100) : 0}
            size="small"
            status={r.receivedQty >= r.expectedQty ? 'success' : 'active'}
          />
        ),
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      width: 105,
      render: (r) =>
        r.isUnplanned ? (
          <V4StatusPill label={tr('Unplanned', '未预报')} tone="amber" />
        ) : r.expectedQty === null ? (
          <V4StatusPill label={tr('Counting', '盲盘中')} tone="primary" />
        ) : r.receivedQty >= r.expectedQty ? (
          <V4StatusPill label={tr('Complete', '已收齐')} tone="green" />
        ) : (
          <V4StatusPill label={tr('Pending', '待收')} tone="primary" />
        ),
    },
    {
      key: 'quickAction',
      title: tr('Action', '快捷操作'),
      width: 120,
      align: 'right',
      render: (r) => {
        if (!canReceive || !order || !SCANNABLE.includes(order.status) || r.product.hasSerialNumber || r.expectedQty === null) {
          return <span className="text-v4-muted text-[12px]">—</span>;
        }
        const remaining = r.expectedQty - r.receivedQty;
        if (remaining <= 0) {
          return <span className="text-v4-muted text-[12px]">—</span>;
        }
        return (
          <Button
            size="small"
            type="primary"
            disabled={receivingBusy}
            onClick={() => void handleScan(r.product.sku, remaining)}
          >
            {tr(`Receive +${remaining}`, `收齐 +${remaining}`)}
          </Button>
        );
      },
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      <V4PageHeader
        title={tr('Receiving Bench', '收货操作工作台')}
        subtitle={tr(
          'Select a receiving order, scan barcodes/SKUs with batch quantity, or one-click receive remaining units',
          '选择收货单后扫码或按数量批量登记入库，也支持明细行一键收齐',
        )}
        extra={
          <button
            type="button"
            onClick={() => navigate('/inbound/receiving')}
            className="v4-btn-ghost"
          >
            <IconChevronLeft size={15} />
            <span>{tr('Back to Orders', '返回列表')}</span>
          </button>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-4 min-w-0 lg:sticky lg:top-4">
          <V4Card
            title={
              <span className="inline-flex items-center gap-2">
                <IconPda size={18} className="text-v4-primary" />
                <span>{tr('Barcode Scanner', '扫码收货')}</span>
              </span>
            }
          >
            <div className="mb-4">
              <div className="text-[12px] font-medium text-v4-muted mb-1.5">
                {tr('Receiving Order (Checking / Receiving only)', '收货单（仅验收中 / 收货中可扫描）')}
              </div>
              <Select
                allowClear
                showSearch
                loading={optionsLoading}
                optionFilterProp="label"
                placeholder={
                  optionsLoading
                    ? tr('Loading receiving orders...', '正在加载待收货单…')
                    : options.length
                      ? tr('Select receiving order', '选择收货单')
                      : tr('No scannable receiving orders', '当前没有可扫描的收货单')
                }
                style={{ width: '100%' }}
                value={orderId}
                onChange={(v) => {
                  setOrderId(v);
                  setLastStatus('idle');
                  setCreatedCases([]);
                }}
                options={options.map((o) => {
                  const wh = o.warehouseCode || o.warehouseName || '—';
                  const cust = o.customerName || o.customer?.name || '—';
                  return {
                    value: o.id,
                    label: `${o.receivingNo} · ${wh} · ${cust} · ${o.status}`,
                  };
                })}
              />
            </div>

            {isBlindMasked && (
              <Alert
                className="mb-3"
                type="info"
                showIcon
                message={tr('Blind Receiving Active', '盲收模式已开启')}
                description={tr(
                  'Expected quantities are hidden from operators; scan actual physical counts.',
                  '系统已对操作员隐藏预期数量，请按现场实物逐件盲盘。',
                )}
              />
            )}

            <div className="mb-3">
              <div className="mb-1 text-[11px] font-medium text-v4-muted">
                {tr('Item Condition', '扫码货况')}
              </div>
              <Segmented
                block
                value={condition}
                onChange={(v) => setCondition(v as 'GOOD' | 'DAMAGED')}
                options={[
                  { value: 'GOOD', label: tr('Good', '良品') },
                  { value: 'DAMAGED', label: tr('Damaged (Quarantine)', '破损隔离') },
                ]}
              />
            </div>

            <div className="mb-2 flex items-center justify-between rounded-[12px] bg-v4-elevated border border-v4-border px-3 py-2">
              <div className="pr-2">
                <div className="text-[12px] font-medium text-v4-heading">
                  {tr('Flexible Over-Receipt Quarantine', '柔性超收暂存模式')}
                </div>
                <div className="text-[11px] text-v4-muted">
                  {tr(
                    'Route excess units to PENDING_CHECK quarantine instead of blocking scan',
                    '开启后超出预报的数量自动记入超收暂存，不拒收海运柜',
                  )}
                </div>
              </div>
              <Switch checked={allowOverReceipt} onChange={setAllowOverReceipt} />
            </div>

            <div className="mb-3 flex items-center justify-between rounded-[12px] bg-v4-elevated border border-v4-border px-3 py-2">
              <div className="pr-2">
                <div className="text-[12px] font-medium text-v4-heading">
                  {tr('Allow Unplanned Shipper SKU', '允许扫入未预报 SKU')}
                </div>
                <div className="text-[11px] text-v4-muted">
                  {tr(
                    'Accept same-customer SKU not listed on ASN into quarantine & open discrepancy',
                    '允许扫描同货主未在预报单内的 SKU，自动隔离暂存并立案差异单',
                  )}
                </div>
              </div>
              <Switch checked={allowUnplanned} onChange={setAllowUnplanned} />
            </div>

            <div className="mb-3 grid grid-cols-2 gap-2">
              <div>
                <div className="mb-1 text-[11px] font-medium text-v4-muted">
                  {tr('Lot / Batch No (optional)', '批次号 Lot No（选填/批次品必填）')}
                </div>
                <Input
                  value={lotNoInput}
                  onChange={(e) => setLotNoInput(e.target.value)}
                  placeholder="LOT-2026-01"
                  allowClear
                  disabled={!order || !canReceive}
                  className="v4-mono"
                />
              </div>
              <div>
                <div className="mb-1 text-[11px] font-medium text-v4-muted">
                  {tr('Expiry Date (optional)', '效期 Expiry Date（选填/效期品必填）')}
                </div>
                <Input
                  value={expiryDateInput}
                  onChange={(e) => setExpiryDateInput(e.target.value)}
                  placeholder="YYYY-MM-DD"
                  allowClear
                  disabled={!order || !canReceive}
                  className="v4-mono"
                />
              </div>
            </div>

            <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-v4-muted">
              <span>{tr('Barcode / SKU & Qty', '条码 / SKU 与收货数量')}</span>
              <span>{tr('Qty defaults to 1; edit for bulk cartons', '默认 1 件，整箱可改数量批量收')}</span>
            </div>
            <div className="flex items-center gap-2">
              <Input
                ref={scanRef}
                size="large"
                value={scanValue}
                onChange={(e) => setScanValue(e.target.value)}
                onPressEnter={() => void handleScan(scanValue)}
                placeholder={tr('Scan barcode / SKU', '扫描或输入条码 / SKU')}
                prefix={<ScanOutlined className="text-v4-primary" />}
                disabled={!order || !canReceive || receivingBusy}
                allowClear
                className="v4-mono flex-1"
                style={{ fontSize: 15 }}
              />
              <InputNumber
                size="large"
                min={1}
                max={99999}
                precision={0}
                value={scanQty}
                onChange={(v) => setScanQty(typeof v === 'number' && v >= 1 ? Math.trunc(v) : 1)}
                disabled={!order || !canReceive || receivingBusy}
                aria-label={tr('Receive Quantity', '收货数量')}
                style={{ width: 78 }}
              />
              <Button
                type="primary"
                size="large"
                loading={receivingBusy}
                disabled={!order || !canReceive || !scanValue.trim()}
                onClick={() => void handleScan(scanValue)}
              >
                {tr('Receive', '收货')}
              </Button>
            </div>

            {lastStatus !== 'idle' && (
              <Alert className="mt-3" type={alertType[lastStatus]} message={lastMsg} showIcon />
            )}

            {createdCases.length > 0 && (
              <Alert
                className="mt-3"
                type="warning"
                showIcon
                message={tr('Auto-opened Variance Exception Cases', '已自动立案差异索赔/待确认工单')}
                description={
                  <ul className="m-0 pl-4 text-[12px] space-y-1">
                    {createdCases.map((c) => (
                      <li key={c.caseNo}>
                        <span className="v4-mono font-semibold">{c.caseNo}</span> · {c.title}
                      </li>
                    ))}
                  </ul>
                }
              />
            )}

            <div className={`my-5 grid gap-3 ${totalOverReceived > 0 ? 'grid-cols-3' : 'grid-cols-2'}`}>
              <div className="rounded-[16px] bg-v4-elevated border border-v4-border px-4 py-3 text-center">
                <div className="text-[11px] font-medium text-v4-muted">{tr('Received Units', '已收件数')}</div>
                <div className="mt-1 v4-mono text-[26px] font-bold text-v4-primary leading-tight">
                  {totalReceived}
                </div>
              </div>
              <div className="rounded-[16px] bg-v4-elevated border border-v4-border px-4 py-3 text-center">
                <div className="text-[11px] font-medium text-v4-muted">{tr('Expected Units', '预期件数')}</div>
                <div className="mt-1 v4-mono text-[26px] font-bold text-v4-heading leading-tight">
                  {isBlindMasked ? '—' : totalExpected}
                </div>
              </div>
              {totalOverReceived > 0 && (
                <div className="rounded-[16px] bg-amber-50/70 border border-amber-300 px-3 py-3 text-center">
                  <div className="text-[11px] font-medium text-amber-700">
                    {tr('Over-Quarantine', '超收暂存')}
                  </div>
                  <div className="mt-1 v4-mono text-[26px] font-bold text-amber-600 leading-tight">
                    +{totalOverReceived}
                  </div>
                </div>
              )}
            </div>

            {order && (
              <div className="mb-4 text-center">
                <V4StatusPill
                  label={order.status}
                  tone={order.status === 'RECEIVING' ? 'primary' : 'neutral'}
                />
              </div>
            )}

            {order &&
            totalCounted > 0 &&
            !isBlindMasked &&
            totalReceived < totalExpected &&
            order.status === 'RECEIVING' &&
            canReceive ? (
              <Popconfirm
                title={tr(
                  'Some items are short-received. Complete with actual quantity and generate putaway tasks?',
                  '尚有商品未收齐，确定按实收数量完成收货并生成上架任务吗？',
                )}
                okText={tr('Confirm Complete', '确认完成')}
                cancelText={tr('Continue Scanning', '继续收货')}
                onConfirm={handleComplete}
              >
                <Button
                  type="primary"
                  block
                  size="large"
                  icon={<SaveOutlined />}
                  loading={completing}
                  style={{ height: 46 }}
                >
                  {tr('Complete Receiving (Partial)', '完成收货（部分实收）')}
                </Button>
              </Popconfirm>
            ) : (
              <Button
                type="primary"
                block
                size="large"
                icon={<SaveOutlined />}
                loading={completing}
                disabled={!order || totalCounted <= 0 || !canReceive || order.status !== 'RECEIVING'}
                onClick={handleComplete}
                style={{ height: 46 }}
              >
                {tr('Complete Receiving', '完成收货')}
              </Button>
            )}

            {order && order.status !== 'RECEIVING' && !allReceived && (
              <div className="mt-2.5 text-center text-[11.5px] text-v4-muted">
                {order.status === 'CHECKING'
                  ? tr('Scan at least 1 unit to begin receiving', '请先至少扫码实收 1 件商品')
                  : tr('Order already finalized', '当前状态不可重复完成收货')}
              </div>
            )}
            {!canReceive && (
              <div className="mt-2.5 text-center text-[11.5px] text-v4-muted">
                {tr('Your role does not have receiving permission', '当前角色无收货权限')}
              </div>
            )}
            {order && (
              <div className="mt-4 border-t border-v4-border pt-4">
                <EvidenceUploader
                  warehouseId={order.warehouseId}
                  customerId={order.customerId}
                  entityType="RECEIVING_ORDER"
                  entityId={order.id}
                />
              </div>
            )}
          </V4Card>
        </div>

        <div className="lg:col-span-8 min-w-0">
          <V4Card
            title={
              <span className="inline-flex items-center gap-2">
                <IconInbound size={18} className="text-v4-primary" />
                <span className="v4-mono">
                  {order
                    ? `${order.receivingNo} · ${tr('Line Items', '商品明细')}`
                    : tr('Line Items', '商品明细')}
                </span>
              </span>
            }
            extra={
              order && (
                <V4StatusPill
                  label={`${order.items.length} SKU`}
                  tone="primary"
                  showDot={false}
                />
              )
            }
          >
            {!order ? (
              <div className="py-16">
                <Empty description={tr('Select a receiving order to begin scanning', '请选择一张收货单开始扫码')} />
              </div>
            ) : (
              <V4DataTable<ReceivingItem>
                columns={columns}
                dataSource={order.items}
                rowKey="id"
                pagination={false}
              />
            )}
          </V4Card>
        </div>
      </div>

      <Modal
        open={!!snTarget}
        title={tr(
          `Serial Number Required — ${snTarget?.product.sku ?? ''}`,
          `序列号强控收货 — ${snTarget?.product.sku ?? ''}`,
        )}
        onCancel={() => {
          setSnTarget(null);
          setSnInput('');
          scanRef.current?.focus();
        }}
        onOk={handleSubmitSnReceive}
        okText={tr('Confirm SN Receive', '确认录入 SN 并收货 +1')}
      >
        <div className="space-y-3">
          <div className="text-[12.5px] text-v4-muted">
            <Tag color="purple">SN</Tag>
            {tr(
              'This SKU enforces unit-level serial tracking. Scan the unique serial number to receive +1 unit.',
              '该商品已开启序列号全链路强控，请逐件扫描唯一序列号完成收货 +1。',
            )}
          </div>
          <Input
            autoFocus
            size="large"
            value={snInput}
            onChange={(e) => setSnInput(e.target.value)}
            onPressEnter={handleSubmitSnReceive}
            placeholder={tr('Scan unique Serial No...', '请扫描唯一序列号 (SN)…')}
            className="font-mono"
          />
        </div>
      </Modal>
    </div>
  );
};

export default ReceivingWorkbench;
