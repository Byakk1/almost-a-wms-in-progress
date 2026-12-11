import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Input, InputNumber, Table, Tag } from 'antd';
import { FloorShell, playScanTone } from './FloorShell';
import { V4Card, V4StatusPill } from '../../components/v4';
import { useI18n } from '../../i18n';
import request from '../../utils/request';
import { message } from '../../utils/feedback';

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

const PackBySkuStation: React.FC = () => {
  const { tr } = useI18n();
  const [scanCode, setScanCode] = useState('');
  const [weightOverride, setWeightOverride] = useState<number | null>(null);
  const [queue, setQueue] = useState<SkuQueueItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [packing, setPacking] = useState(false);
  const [lastPacked, setLastPacked] = useState<{ orderNo: string; sku: string; qty: number } | null>(null);
  const inputRef = useRef<any>(null);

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
    setPacking(true);
    try {
      const res: any = await request.post('/outbound-orders/pack-by-sku/scan', {
        skuOrBarcode: code,
        ...(weightOverride && weightOverride > 0 ? { weightKg: weightOverride } : {}),
      });
      const data = res?.data;
      playScanTone('ok');
      setLastPacked({ orderNo: data.orderNo, sku: data.sku, qty: data.packedQty });
      message.success(
        tr(
          `Packed ${data.orderNo} (${data.sku} × ${data.packedQty})`,
          `已完成单品打包 ${data.orderNo}（${data.sku} × ${data.packedQty}）`,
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
      titleEn="Pack by SKU Station"
      titleZh="按 SKU 打包工位"
      subtitleEn="Scan a SKU or barcode to immediately pack & complete the next single-SKU order in queue"
      subtitleZh="专用于爆品单品桌：连续扫描 SKU 或商品条码，自动匹配并一键完成下一单打包"
      badge={<V4StatusPill label={tr(`${queue.length} in queue`, `待打单品 ${queue.length}`)} tone="chart2" />}
    >
      <V4Card>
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
            className="mt-3 rounded-xl px-4 py-2.5 text-[13px] font-semibold"
            style={{ backgroundColor: 'var(--status-green-bg)', color: 'var(--status-green)' }}
          >
            {tr(
              `Last packed: ${lastPacked.orderNo} — ${lastPacked.sku} × ${lastPacked.qty}`,
              `最近完单：${lastPacked.orderNo} — ${lastPacked.sku} × ${lastPacked.qty}`,
            )}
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
