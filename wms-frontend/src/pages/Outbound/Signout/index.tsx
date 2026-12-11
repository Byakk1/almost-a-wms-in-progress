import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, Modal, Result, Spin } from 'antd';
import { ScanOutlined, SendOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import request from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  V4PageHeader,
  V4Card,
  V4DataTable,
  V4StatusPill,
  IconChevronLeft,
  IconPda,
  IconTransit,
  type V4Column,
} from '../../../components/v4';

interface OutboundRow {
  id: string;
  orderNo: string;
  customerName: string;
  status: string;
  trackingNo: string | null;
  carrier: string | null;
  shipToCountry?: string | null;
  packageActualWeight?: string | number | null;
  packageBillingWeight?: string | number | null;
  totalWeightKg?: string | number | null;
}

interface SignoutItem {
  key: string;
  id: string;
  trackingNo: string;
  orderNo: string;
  customerName: string;
  carrier: string;
  weight: number;
  scannedAt: string;
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

const OrderSignout: React.FC = () => {
  const { tr } = useI18n();
  const navigate = useNavigate();
  const scanRef = useRef<any>(null);
  const canSign = useCan('outbound.sign');

  const [scanValue, setScanValue] = useState('');
  const [items, setItems] = useState<SignoutItem[]>([]);
  const [lastStatus, setLastStatus] = useState<'idle' | 'ok' | 'error' | 'dup'>('idle');
  const [lastMsg, setLastMsg] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [signedCount, setSignedCount] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);

  const [queue, setQueue] = useState<OutboundRow[]>([]);
  const [loadingQueue, setLoadingQueue] = useState(false);

  const loadQueue = useCallback(async () => {
    setLoadingQueue(true);
    try {
      const res: any = await request.get('/outbound-orders', {
        params: { status: 'SHIPPED', pageSize: 200 },
      });
      setQueue(res?.data ?? []);
    } catch {
      // request.ts interceptor surfaces errors
    } finally {
      setLoadingQueue(false);
    }
  }, []);

  useEffect(() => {
    loadQueue();
    scanRef.current?.focus();
  }, [loadQueue]);

  const handleScan = async (val: string) => {
    const v = val.trim();
    if (!v) return;

    if (items.find((i) => i.trackingNo === v)) {
      setLastStatus('dup');
      setLastMsg(tr(`Duplicate scan: ${v} is already staged`, `重复扫描：${v} 已在签出列表中`));
      setScanValue('');
      return;
    }

    let order = queue.find((o) => o.trackingNo === v);
    if (!order) {
      try {
        const res: any = await request.get('/outbound-orders', {
          params: { status: 'SHIPPED', trackingNo: v, pageSize: 10 },
        });
        const rows: OutboundRow[] = res?.data ?? [];
        order = rows.find((o) => o.trackingNo === v);
      } catch {
        // ignore lookup failure
      }
    }
    if (!order) {
      setLastStatus('error');
      setLastMsg(
        tr(
          `No eligible SHIPPED order matched: ${v}`,
          `未匹配到待签出订单：${v}（仅「已发货」状态可签出）`,
        ),
      );
      message.error(tr('Tracking number unrecognized or order not eligible', '面单号未识别或该订单不可签出'));
      setScanValue('');
      return;
    }

    const weight =
      num(order.packageBillingWeight) || num(order.packageActualWeight) || num(order.totalWeightKg);
    setItems((prev) => [
      {
        key: order.id,
        id: order.id,
        trackingNo: v,
        orderNo: order.orderNo,
        customerName: order.customerName,
        carrier: order.carrier || '—',
        weight,
        scannedAt: new Date().toLocaleTimeString('en-GB'),
      },
      ...prev,
    ]);
    setLastStatus('ok');
    setLastMsg(
      `${order.orderNo} — ${order.customerName} — ${order.carrier || tr('Unspecified carrier', '未指定承运商')}`,
    );
    setScanValue('');
  };

  const handleBulkImportSignout = async () => {
    const lines = importText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      message.warning(tr('Paste order numbers or tracking numbers (one per line)', '请每行输入一个出库单号或跟踪号'));
      return;
    }
    setImporting(true);
    try {
      const rows = lines.map((line) =>
        line.startsWith('OUT-') ? { orderNo: line } : { trackingNo: line },
      );
      const res: any = await request.post('/outbound-orders/batch-signout', { rows });
      const d = res?.data;
      message.success(
        tr(
          `Bulk sign-out finished: ${d?.signedCount ?? 0} / ${d?.total ?? lines.length} succeeded`,
          `导入签出完成：成功 ${d?.signedCount ?? 0} / ${d?.total ?? lines.length} 票`,
        ),
      );
      setImportOpen(false);
      setImportText('');
      loadQueue();
    } catch {
      // handled by interceptor
    } finally {
      setImporting(false);
    }
  };

  const handleSubmit = async () => {
    if (items.length === 0) {
      message.warning(tr('Please scan at least one parcel first', '请先扫描包裹'));
      return;
    }
    setSubmitting(true);
    let ok = 0;
    const failedItems: SignoutItem[] = [];
    for (const it of items) {
      try {
        await request.post(`/outbound-orders/${it.id}/sign`);
        ok += 1;
      } catch {
        failedItems.push(it);
      }
    }
    setSignedCount(ok);
    setSubmitting(false);
    if (failedItems.length === 0 && ok > 0) {
      setSubmitted(true);
      loadQueue();
    } else {
      setItems(failedItems);
      if (ok > 0) {
        message.warning(
          tr(
            `Partially signed out: ${ok} succeeded, ${failedItems.length} failed (failed items retained)`,
            `部分签出完成：成功 ${ok} 件，失败 ${failedItems.length} 件（失败单据仍保留在列表中）`,
          ),
        );
        loadQueue();
      }
    }
  };

  const totalWeight = items.reduce((s, i) => s + i.weight, 0);
  const alertType: Record<string, 'success' | 'error' | 'warning' | 'info'> = {
    ok: 'success',
    error: 'error',
    dup: 'warning',
    idle: 'info',
  };

  const columns: V4Column<SignoutItem>[] = [
    {
      key: 'trackingNo',
      title: tr('Tracking No', '面单号'),
      width: 190,
      mono: true,
      render: (r) => (
        <code className="v4-mono text-[12px] bg-v4-elevated border border-v4-border text-v4-heading px-2 py-0.5 rounded-[8px]">
          {r.trackingNo}
        </code>
      ),
    },
    {
      key: 'orderNo',
      title: tr('Order No', '订单号'),
      width: 170,
      mono: true,
      render: (r) => <span className="v4-mono font-semibold text-v4-ink">{r.orderNo}</span>,
    },
    {
      key: 'customerName',
      title: tr('Customer', '客户'),
      render: (r) => <span className="text-v4-ink">{r.customerName}</span>,
    },
    {
      key: 'carrier',
      title: tr('Carrier', '承运商'),
      dataIndex: 'carrier',
      width: 130,
    },
    {
      key: 'weight',
      title: tr('Weight (kg)', '重量(kg)'),
      width: 100,
      align: 'right',
      mono: true,
      render: (r) => (r.weight ? r.weight.toFixed(3) : '—'),
    },
    {
      key: 'scannedAt',
      title: tr('Scanned At', '扫描时间'),
      width: 95,
      mono: true,
      render: (r) => <span className="v4-mono text-[12px] text-v4-muted">{r.scannedAt}</span>,
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      width: 100,
      render: () => <V4StatusPill label={tr('Staged', '待提交')} tone="primary" />,
    },
  ];

  if (submitted) {
    return (
      <div className="flex flex-col gap-5">
        <V4Card>
          <Result
            status="success"
            title={tr(
              `Batch Sign-out Complete: ${signedCount}/${items.length} parcels (${totalWeight.toFixed(2)} kg)`,
              `本批次签出完成！成功 ${signedCount} / ${items.length} 件，合计 ${totalWeight.toFixed(2)} kg`,
            )}
            subTitle={tr('Order status updated to SIGNED', '订单状态已更新为已签出（SIGNED）')}
            extra={[
              <Button
                key="new"
                type="primary"
                onClick={() => {
                  setItems([]);
                  setSubmitted(false);
                  setSignedCount(0);
                  setLastStatus('idle');
                  loadQueue();
                  scanRef.current?.focus();
                }}
              >
                {tr('Start Next Batch', '继续签出下一批')}
              </Button>,
              <Button key="back" onClick={() => navigate('/outbound/picking')}>
                {tr('Back to Outbound Orders', '返回拣货列表')}
              </Button>,
            ]}
          />
        </V4Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <V4PageHeader
        title={tr('Order Sign-out', '订单签出控制台')}
        subtitle={tr(
          'Scan parcel tracking numbers to confirm carrier sign-out (SHIPPED orders only)',
          '扫描包裹面单号，确认物流签出（仅「已发货」订单可签出）',
        )}
        extra={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="v4-btn-primary"
            >
              <span>{tr('Import Sign-out', '导入签出')}</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/outbound/picking')}
              className="v4-btn-ghost"
            >
              <IconChevronLeft size={15} />
              <span>{tr('Outbound Orders', '返回拣货列表')}</span>
            </button>
          </div>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-4 lg:sticky lg:top-4">
          <V4Card
            title={
              <span className="inline-flex items-center gap-2">
                <IconPda size={18} className="text-v4-primary" />
                <span>{tr('Scan Sign-out', '扫码签出')}</span>
              </span>
            }
          >
            <Input
              ref={scanRef}
              size="large"
              value={scanValue}
              onChange={(e) => setScanValue(e.target.value)}
              onPressEnter={() => handleScan(scanValue)}
              placeholder={tr('Scan tracking number + Enter', '扫描包裹面单号 / Enter 确认')}
              prefix={<ScanOutlined className="text-v4-primary" />}
              autoFocus
              allowClear
              className="v4-mono"
              style={{ fontSize: 15 }}
            />

            {lastStatus !== 'idle' && (
              <Alert className="mt-3" type={alertType[lastStatus]} message={lastMsg} showIcon />
            )}

            <div className="my-5 grid grid-cols-2 gap-3">
              <div className="rounded-[16px] bg-v4-elevated border border-v4-border px-4 py-3 text-center">
                <div className="text-[11px] font-medium text-v4-muted">{tr('Scanned', '本批已扫')}</div>
                <div className="mt-1 v4-mono text-[26px] font-bold text-v4-primary leading-tight">
                  {items.length}
                </div>
              </div>
              <div className="rounded-[16px] bg-v4-elevated border border-v4-border px-4 py-3 text-center">
                <div className="text-[11px] font-medium text-v4-muted">{tr('Weight (kg)', '总重量(kg)')}</div>
                <div className="mt-1 v4-mono text-[26px] font-bold text-v4-heading leading-tight">
                  {totalWeight.toFixed(2)}
                </div>
              </div>
            </div>

            <div className="mb-4 text-center text-[12px] text-v4-muted v4-mono">
              <Spin spinning={loadingQueue} size="small">
                {tr(`Eligible queue: ${queue.length} orders`, `待签出队列：${queue.length} 单`)}
              </Spin>
            </div>

            <Button
              type="primary"
              block
              size="large"
              icon={<SendOutlined />}
              loading={submitting}
              disabled={items.length === 0 || !canSign}
              onClick={handleSubmit}
              style={{ height: 46 }}
            >
              {tr(`Confirm Sign-out (${items.length})`, `完成签出 (${items.length} 件)`)}
            </Button>

            {!canSign && (
              <div className="mt-2.5 text-center text-[11.5px] text-v4-muted">
                {tr('Admin role required for sign-out', '仅管理员可执行签出')}
              </div>
            )}
          </V4Card>
        </div>

        <div className="lg:col-span-8">
          <V4Card
            title={
              <span className="inline-flex items-center gap-2">
                <IconTransit size={18} className="text-v4-primary" />
                <span>{tr('Staged Sign-out Batch', '本批签出列表')}</span>
                <V4StatusPill label={`${items.length}`} tone="green" showDot={false} />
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
                  <IconTransit size={26} />
                </div>
                <p className="m-0 text-[13.5px] font-medium text-v4-ink">
                  {tr('Scan parcel tracking numbers to begin sign-out', '请扫描包裹面单号开始签出')}
                </p>
                <p className="text-[12px] mt-1.5 mb-0 text-v4-muted v4-mono">
                  {queue.length === 0
                    ? tr('No SHIPPED orders currently awaiting sign-out', '当前没有「已发货」状态的订单可供签出')
                    : tr(
                        `${queue.length} order(s) ready, e.g. ${queue[0]?.trackingNo ?? ''}`,
                        `当前待签出 ${queue.length} 单，例如 ${queue[0]?.trackingNo ?? ''}`,
                      )}
                </p>
              </div>
            ) : (
              <V4DataTable<SignoutItem>
                columns={columns}
                dataSource={items}
                rowKey="key"
                pagination={false}
              />
            )}
          </V4Card>
        </div>
      </div>

      <Modal
        open={importOpen}
        title={tr('Bulk Import Sign-out', '批量导入签出')}
        onCancel={() => setImportOpen(false)}
        onOk={handleBulkImportSignout}
        confirmLoading={importing}
        okText={tr('Run Batch Sign-out', '执行批量签出')}
      >
        <div className="space-y-2.5">
          <div className="text-[12px] text-v4-muted">
            {tr(
              'Paste one order number (OUT-...) or tracking number per line:',
              '每行粘贴一个出库单号（OUT-…）或承运商跟踪号：',
            )}
          </div>
          <Input.TextArea
            rows={7}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder={'OUT-261211-0001\nTRK-CP-ABCDEF1234'}
            className="font-mono text-[12px]"
          />
        </div>
      </Modal>
    </div>
  );
};

export default OrderSignout;
