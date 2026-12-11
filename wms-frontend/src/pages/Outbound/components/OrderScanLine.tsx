import React, { useEffect, useRef, useState } from 'react';
import { Alert, Input, InputNumber, Space } from 'antd';
import { ScanOutlined } from '@ant-design/icons';
import request, { isStaleError, serverMessage } from '../../../utils/request';
import { useI18n } from '../../../i18n';
import type { OrderDetail } from './types';

interface Props {
  order: OrderDetail;
  endpoint: 'pick' | 'pack';
  field: 'pickedQty' | 'packedQty';
  verb: string;
  disabled?: boolean;
  onScanned: (sku: string, qty: number) => void;
  onStale: () => void;
}

/**
 * Scan input + quantity + status line shared by the pick and pack panels.
 *
 * The input is never disabled while a request runs: focus() on a disabled input does
 * nothing, and a scanner gun needs the cursor back after every scan.
 */
const OrderScanLine: React.FC<Props> = ({
  order,
  endpoint,
  field,
  verb,
  disabled,
  onScanned,
  onStale,
}) => {
  const { tr } = useI18n();
  const scanRef = useRef<any>(null);
  const busyRef = useRef(false);
  const [value, setValue] = useState('');
  const [qty, setQty] = useState<number>(1);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  // A modal takes focus as it opens, so wait a frame before claiming it.
  useEffect(() => {
    const frame = requestAnimationFrame(() => scanRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [order.id]);

  const scan = async () => {
    const code = value.trim();
    setValue('');
    scanRef.current?.focus();
    if (!code) return;
    if (busyRef.current) {
      setStatus({
        ok: false,
        text: tr(`Previous scan still processing, please rescan: ${code}`, `上一次扫描还在处理，请重新扫描：${code}`),
      });
      return;
    }

    // The endpoints key on SKU, so a scanned barcode is resolved against this order first.
    const item = order.items.find((i) => i.sku === code || (i.barcode && i.barcode === code));
    if (!item) {
      setStatus({
        ok: false,
        text: tr(`Item not found on order ${order.orderNo}: ${code}`, `订单 ${order.orderNo} 中没有该商品：${code}`),
      });
      return;
    }

    const count = qty;
    busyRef.current = true;
    try {
      // The server owns the count and refuses to exceed it, so its answer is displayed.
      const res: any = await request.post(`/outbound-orders/${order.id}/${endpoint}`, {
        sku: item.sku,
        qty: count,
      });
      const updated = res?.data?.[field] ?? item[field] + count;
      onScanned(item.sku, updated);
      setStatus({
        ok: true,
        text: tr(
          `${item.sku} ${verb} ${updated}/${item.requiredQty}`,
          `${item.sku} 已${verb} ${updated}/${item.requiredQty}`,
        ),
      });
    } catch (err) {
      if (isStaleError(err)) {
        onStale();
        return;
      }
      setStatus({
        ok: false,
        text: serverMessage(err) ?? tr(`${item.sku} ${verb} failed`, `${item.sku} ${verb}失败`),
      });
    } finally {
      busyRef.current = false;
      setQty(1);
      scanRef.current?.focus();
    }
  };

  return (
    <div>
      <Space.Compact block>
        <Input
          aria-label="Scan SKU"
          className="v4-mono"
          ref={scanRef}
          size="large"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onPressEnter={scan}
          placeholder={tr('Scan or enter SKU / barcode + Enter', '扫描 / 输入 SKU 或条码后回车')}
          prefix={<ScanOutlined className="text-v4-primary" />}
          disabled={disabled}
          allowClear
        />
        <InputNumber
          aria-label="Scan quantity"
          size="large"
          min={1}
          precision={0}
          value={qty}
          onChange={(v) => setQty(v ?? 1)}
          disabled={disabled}
          style={{ width: 96 }}
        />
      </Space.Compact>
      {status && (
        <div className="mt-2.5" role="status" aria-live="polite">
          <Alert type={status.ok ? 'success' : 'error'} message={status.text} showIcon />
        </div>
      )}
    </div>
  );
};

export default OrderScanLine;
