import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Input, InputNumber, Select, Switch, Table, Tag } from 'antd';
import { DownloadOutlined, PrinterOutlined } from '@ant-design/icons';
import { FloorShell, playScanTone } from './FloorShell';
import { V4Card, V4StatusPill } from '../../components/v4';
import PackingHardwareBar, { type PackingHardwareBarHandle } from '../../components/v4/PackingHardwareBar';
import { useI18n } from '../../i18n';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import {
  dispatchPrintJob,
  downloadZplFile,
  loadWorkstationPrintConfig,
} from '../../utils/silentPrint';

interface PrinterOption {
  id: string;
  name: string;
  printerType: string;
  paperSize: string;
  endpoint?: string | null;
  isDefault: boolean;
}

interface SkuQueueItem {
  orderId: string;
  orderNo: string;
  status: string;
  customerName: string;
  carrier?: string | null;
  trackingNo?: string | null;
  sku: string;
  barcode?: string | null;
  productName: string;
  requiredQty: number;
  packedQty: number;
  unitWeightKg: number;
}

const AUTO_PRINT_KEY = 'cherry_s7_autoprint_v1';

const PackBySkuStation: React.FC = () => {
  const { tr } = useI18n();
  const [scanCode, setScanCode] = useState('');
  const [weightOverride, setWeightOverride] = useState<number | null>(null);
  const [autoPrint, setAutoPrint] = useState<boolean>(() => {
    try {
      return localStorage.getItem(AUTO_PRINT_KEY) !== 'off';
    } catch {
      return true;
    }
  });
  const [queue, setQueue] = useState<SkuQueueItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [packing, setPacking] = useState(false);
  const [printingLabel, setPrintingLabel] = useState(false);
  const [printers, setPrinters] = useState<PrinterOption[]>([]);
  const [selectedPrinterName, setSelectedPrinterName] = useState<string>('');
  const [printFormat, setPrintFormat] = useState<'ZPL' | 'HTML' | 'PDF'>(() => {
    const cfg = loadWorkstationPrintConfig();
    return cfg.mode === 'BROWSER' ? 'PDF' : 'ZPL';
  });
  const [lastPacked, setLastPacked] = useState<{
    orderId: string;
    orderNo: string;
    warehouseId?: string | null;
    sku: string;
    qty: number;
    printStatus?: string;
    zplPayload?: string;
  } | null>(null);
  const inputRef = useRef<any>(null);
  const hwRef = useRef<PackingHardwareBarHandle>(null);
  const [scaleLock, setScaleLock] = useState<{ locked: boolean; minKg: number | null }>({ locked: false, minKg: null });

  useEffect(() => {
    request
      .get('/printing/printers')
      .then((res: any) => {
        const list: PrinterOption[] = Array.isArray(res?.data) ? res.data : [];
        setPrinters(list);
        const def = list.find((p) => p.isDefault) ?? list[0];
        if (def) {
          setSelectedPrinterName(def.name);
          if (def.printerType === 'ZPL') setPrintFormat('ZPL');
          else setPrintFormat('PDF');
        }
      })
      .catch(() => undefined);
  }, []);

  const toggleAutoPrint = (checked: boolean) => {
    setAutoPrint(checked);
    try {
      localStorage.setItem(AUTO_PRINT_KEY, checked ? 'on' : 'off');
    } catch {
      // ignore storage quota errors
    }
  };

  const triggerLabelPrint = useCallback(
    async (orderId: string, orderNo: string, isReprint = false) => {
      setPrintingLabel(true);
      try {
        const activePrinter = printers.find((p) => p.name === selectedPrinterName);
        // PRD-403: Fix S7 404 — invoke POST /printing/print with PrintDocumentDto
        const printRes: any = await request.post('/printing/print', {
          docType: 'SHIPPING_LABEL',
          entityId: orderId,
          queryCode: orderNo,
          format: printFormat,
          ...(selectedPrinterName ? { printerName: selectedPrinterName } : {}),
          ...(isReprint ? { reason: 'S7 Pack-by-SKU quick reprint' } : {}),
        });
        const p = printRes?.data;
        const fmt = String(p?.format ?? printFormat).toUpperCase();
        const payload = String(p?.payload ?? '');

        if (!payload) {
          return { printStatus: tr('Print log recorded', '已记录打印任务') };
        }

        const dispatched = await dispatchPrintJob({
          format: fmt,
          payload,
          docName: `${orderNo}-label`,
          printerName: activePrinter?.name || selectedPrinterName || undefined,
          endpoint: activePrinter?.endpoint || undefined,
        });
        return {
          printStatus: dispatched.detail,
          ...(dispatched.zplPayload ? { zplPayload: dispatched.zplPayload } : {}),
        };
      } catch {
        return { printStatus: tr('Packed (label print skipped/unavailable)', '已打包（面单打印失败或未上传）') };
      } finally {
        setPrintingLabel(false);
      }
    },
    [printFormat, printers, selectedPrinterName, tr],
  );

  const loadQueue = useCallback(async (sku?: string) => {
    setLoading(true);
    try {
      const res: any = await request.get('/outbound-orders/pack-by-sku/queue', {
        params: sku ? { sku } : undefined,
      });
      setQueue(Array.isArray(res?.data) ? res.data : []);
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  const handleScan = async () => {
    const code = scanCode.trim();
    if (!code || packing) return;
    // PRD-403: Reject BOTH manual under-weighing AND null-clearing bypass when scale lock is active.
    if (
      scaleLock.locked &&
      scaleLock.minKg != null &&
      (weightOverride == null || weightOverride < scaleLock.minKg - 0.005)
    ) {
      message.error(
        tr(
          `Scale weight is locked at ${scaleLock.minKg.toFixed(3)} kg — clearing or under-weighing is blocked`,
          `电子秤已锁定实重 ${scaleLock.minKg.toFixed(3)} kg，禁止清空或手工改小重量`,
        ),
      );
      return;
    }
    setPacking(true);
    try {
      const res: any = await request.post('/outbound-orders/pack-by-sku/scan', {
        skuOrBarcode: code,
        ...(weightOverride && weightOverride > 0 ? { weightKg: weightOverride } : {}),
        ...(scaleLock.locked && scaleLock.minKg != null ? { scaleWeightKg: scaleLock.minKg } : {}),
      });
      const data = res?.data;
      const packedWarehouseId = data?.warehouseId ?? data?.order?.warehouseId ?? (queue[0] as any)?.warehouseId ?? null;
      playScanTone('ok');
      await hwRef.current?.capturePhotoIfReady({
        warehouseId: packedWarehouseId,
        orderId: data.orderId,
        orderNo: data.orderNo,
      });
      let printInfo: { printStatus?: string; zplPayload?: string } = {};
      if (autoPrint && data?.orderId) {
        printInfo = await triggerLabelPrint(data.orderId, data.orderNo, false);
      }
      setLastPacked({
        orderId: data.orderId,
        orderNo: data.orderNo,
        warehouseId: packedWarehouseId,
        sku: data.sku,
        qty: data.packedQty,
        ...printInfo,
      });
      message.success(
        tr(
          `Packed ${data.orderNo} (${data.sku} × ${data.packedQty})${printInfo.printStatus ? ` · ${printInfo.printStatus}` : ''}`,
          `已完成单品打包 ${data.orderNo}（${data.sku} × ${data.packedQty}）${printInfo.printStatus ? ` · ${printInfo.printStatus}` : ''}`,
        ),
      );
      setScanCode('');
      await loadQueue();
    } catch {
      playScanTone('err');
    } finally {
      setPacking(false);
      inputRef.current?.focus();
    }
  };

  return (
    <FloorShell
      stationCode="S7"
      titleEn="Pack by SKU Station (Scan-to-Print)"
      titleZh="按 SKU 爆款极速打包台"
      subtitleEn="Scan a SKU or barcode to immediately pack the next single-SKU order and auto-trigger shipping label print"
      subtitleZh="专用于爆品一单一件桌：扫 1 次 SKU/商品条码自动核销 1 单并联动吐出面单（Scan-SKU-to-Print）"
      badge={<V4StatusPill label={tr(`${queue.length} in queue`, `待打单品 ${queue.length}`)} tone="chart2" />}
    >
      <V4Card>
        <div className="mb-3">
          <PackingHardwareBar
            ref={hwRef}
            warehouseId={lastPacked?.warehouseId ?? (queue[0] as any)?.warehouseId ?? null}
            orderId={lastPacked?.orderId ?? queue[0]?.orderId ?? null}
            orderNo={lastPacked?.orderNo ?? queue[0]?.orderNo ?? null}
            onWeightReading={(kg) => setWeightOverride(kg)}
            onTareReset={() => setWeightOverride(null)}
            onScaleLockChange={(locked, minKg) => setScaleLock({ locked, minKg })}
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Input
            ref={inputRef}
            autoFocus
            size="large"
            value={scanCode}
            onChange={(e) => setScanCode(e.target.value)}
            onPressEnter={handleScan}
            placeholder={tr('Scan SKU or product barcode and press Enter...', '扫描 SKU 或条码后按回车极速打包…')}
            className="flex-1 min-w-[280px]"
            disabled={packing}
          />
          <InputNumber
            size="large"
            min={0.01}
            step={0.1}
            value={weightOverride}
            onChange={(v) => setWeightOverride(v)}
            placeholder={tr('Weight override (kg)', '可选实重(kg)')}
            style={{ width: 170 }}
          />
          <div className="flex items-center gap-2 rounded-lg border border-v4-border px-3 h-[40px]">
            <PrinterOutlined className="text-v4-muted" />
            <span className="text-[12.5px] font-medium text-v4-ink">
              {tr('Auto-Print', '自动打单')}
            </span>
            <Switch size="small" checked={autoPrint} onChange={toggleAutoPrint} />
            <Select
              size="small"
              value={printFormat}
              onChange={(v) => setPrintFormat(v)}
              style={{ width: 82 }}
              options={[
                { value: 'ZPL', label: 'ZPL' },
                { value: 'PDF', label: 'PDF' },
                { value: 'HTML', label: 'HTML' },
              ]}
            />
            {printers.length > 0 && (
              <Select
                size="small"
                value={selectedPrinterName}
                onChange={setSelectedPrinterName}
                style={{ width: 148 }}
                options={printers.map((p) => ({ value: p.name, label: p.name }))}
              />
            )}
          </div>
          <button
            type="button"
            onClick={handleScan}
            disabled={packing || !scanCode.trim()}
            className="v4-btn-primary h-[40px] px-6"
          >
            {tr('Pack Next Order', '打包下一单')}
          </button>
        </div>

        {lastPacked && (
          <div
            className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-2.5 text-[13px] font-semibold"
            style={{ backgroundColor: 'var(--status-green-bg)', color: 'var(--status-green)' }}
          >
            <div>
              {tr(
                `Last packed: ${lastPacked.orderNo} — ${lastPacked.sku} × ${lastPacked.qty}`,
                `最近完单：${lastPacked.orderNo} — ${lastPacked.sku} × ${lastPacked.qty}`,
              )}
              {lastPacked.printStatus ? ` · ${lastPacked.printStatus}` : ''}
            </div>
            <div className="flex items-center gap-2">
              {lastPacked.zplPayload && (
                <>
                  <Button
                    size="small"
                    onClick={() => {
                      void navigator.clipboard?.writeText(lastPacked.zplPayload ?? '');
                      message.success(tr('ZPL copied to clipboard', 'ZPL 指令已复制到剪贴板'));
                    }}
                  >
                    {tr('Copy ZPL', '复制 ZPL')}
                  </Button>
                  <Button
                    size="small"
                    icon={<DownloadOutlined />}
                    onClick={() => downloadZplFile(lastPacked.zplPayload ?? '', `${lastPacked.orderNo}-label`)}
                  >
                    .zpl
                  </Button>
                </>
              )}
              <Button
                size="small"
                icon={<PrinterOutlined />}
                loading={printingLabel}
                onClick={async () => {
                  const res = await triggerLabelPrint(lastPacked.orderId, lastPacked.orderNo, true);
                  setLastPacked((prev) => (prev ? { ...prev, ...res } : prev));
                }}
              >
                {tr('Reprint Label', '补打面单')}
              </Button>
            </div>
          </div>
        )}
      </V4Card>

      <V4Card title={tr('Single-SKU Packing Queue', '待打包单品订单队列')}>
        <Table
          rowKey="orderId"
          size="small"
          loading={loading}
          dataSource={queue}
          pagination={{ pageSize: 15 }}
          columns={[
            { title: tr('Order No', '出库单号'), dataIndex: 'orderNo', render: (v: string) => <span className="font-mono font-semibold">{v}</span> },
            { title: 'SKU', dataIndex: 'sku', render: (v: string) => <Tag color="blue">{v}</Tag> },
            { title: tr('Product', '商品'), dataIndex: 'productName' },
            { title: tr('Qty', '数量'), dataIndex: 'requiredQty' },
            { title: tr('Status', '状态'), dataIndex: 'status', render: (v: string) => <Tag>{v}</Tag> },
            { title: tr('Customer', '客户'), dataIndex: 'customerName' },
            { title: tr('Carrier', '承运商'), dataIndex: 'carrier', render: (v?: string) => v || '—' },
          ]}
        />
      </V4Card>
    </FloorShell>
  );
};

export default PackBySkuStation;
