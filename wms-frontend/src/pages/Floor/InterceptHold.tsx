import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Input, Table, Tag } from 'antd';
import { FloorShell, playScanTone } from './FloorShell';
import { V4Card, V4StatusPill } from '../../components/v4';
import { useI18n } from '../../i18n';
import request from '../../utils/request';
import { message } from '../../utils/feedback';

interface InterceptRow {
  id: string;
  interceptNo: string;
  interceptType: string;
  status: string;
  reason?: string | null;
  outboundOrder: {
    id: string;
    orderNo: string;
    status: string;
    carrier?: string | null;
    trackingNo?: string | null;
    customer?: { name: string };
  };
}

const InterceptHoldStation: React.FC = () => {
  const { tr } = useI18n();
  const [rows, setRows] = useState<InterceptRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [scanCode, setScanCode] = useState('');
  const [working, setWorking] = useState(false);
  const inputRef = useRef<any>(null);

  const loadActive = useCallback(async () => {
    setLoading(true);
    try {
      const res: any = await request.get('/intercepts', { params: { pageSize: 100 } });
      const all: InterceptRow[] = Array.isArray(res?.data) ? res.data : [];
      setRows(all.filter((r) => ['REQUESTED', 'LOGISTICS_NOTIFIED', 'WAREHOUSE_HOLDING'].includes(r.status)));
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadActive();
  }, [loadActive]);

  const completeByRow = async (row: InterceptRow, scanned?: string) => {
    setWorking(true);
    try {
      await request.post(`/intercepts/${row.id}/complete`, {
        scannedCode: scanned || row.outboundOrder.orderNo,
      });
      playScanTone('ok');
      message.success(
        tr(
          `Intercept ${row.interceptNo} completed & order restocked`,
          `拦截单 ${row.interceptNo} 已核销完成并释放库存`,
        ),
      );
      setScanCode('');
      await loadActive();
    } catch {
      playScanTone('err');
    } finally {
      setWorking(false);
      inputRef.current?.focus();
    }
  };

  const handleScanComplete = async () => {
    const code = scanCode.trim();
    if (!code || working) return;
    const match = rows.find(
      (r) => r.outboundOrder.orderNo === code || r.outboundOrder.trackingNo === code,
    );
    if (!match) {
      playScanTone('err');
      message.error(tr(`No active intercept found for ${code}`, `未找到单号 ${code} 对应的待处理拦截单`));
      return;
    }
    await completeByRow(match, code);
  };

  return (
    <FloorShell
      stationCode="S10"
      titleEn="Intercept Hold Station"
      titleZh="拦截找货核销台"
      subtitleEn="Scan order number or tracking number once the physical parcel is retrieved to complete intercept & release stock"
      subtitleZh="高优先级红标队列：仓内找到拦截包裹后，扫码单号或跟踪号立即完成拦截并自动释放库存"
      badge={<V4StatusPill label={tr(`${rows.length} active holds`, `待找货拦截 ${rows.length}`)} tone="red" />}
    >
      <V4Card>
        <div className="flex flex-wrap items-center gap-3">
          <Input
            ref={inputRef}
            autoFocus
            size="large"
            value={scanCode}
            onChange={(e) => setScanCode(e.target.value)}
            onPressEnter={handleScanComplete}
            placeholder={tr('Scan intercepted order no or tracking no...', '扫描拦截包裹的出库单号或跟踪号立即核销…')}
            className="flex-1 min-w-[280px]"
            disabled={working}
          />
          <Button type="primary" danger size="large" onClick={handleScanComplete} loading={working}>
            {tr('Confirm Intercept Hold', '扫码确认完成拦截')}
          </Button>
        </div>
      </V4Card>

      <V4Card title={tr('Active Warehouse Intercept Queue', '当前待找货拦截单列表')}>
        <Table
          rowKey="id"
          size="small"
          loading={loading}
          dataSource={rows}
          pagination={{ pageSize: 15 }}
          columns={[
            { title: tr('Intercept No', '拦截单号'), dataIndex: 'interceptNo', render: (v: string) => <span className="font-mono font-bold text-red-600">{v}</span> },
            { title: tr('Order No', '出库单号'), render: (_: unknown, r: InterceptRow) => <span className="font-mono">{r.outboundOrder.orderNo}</span> },
            { title: tr('Tracking No', '跟踪号'), render: (_: unknown, r: InterceptRow) => r.outboundOrder.trackingNo || '—' },
            { title: tr('Order Status', '订单状态'), render: (_: unknown, r: InterceptRow) => <Tag>{r.outboundOrder.status}</Tag> },
            { title: tr('Intercept Status', '拦截状态'), dataIndex: 'status', render: (v: string) => <Tag color="red">{v}</Tag> },
            { title: tr('Reason', '原因'), dataIndex: 'reason', render: (v?: string) => v || '—' },
            {
              title: tr('Action', '操作'),
              render: (_: unknown, r: InterceptRow) => (
                <Button size="small" type="primary" danger loading={working} onClick={() => completeByRow(r)}>
                  {tr('Complete Hold', '确认截回')}
                </Button>
              ),
            },
          ]}
        />
      </V4Card>
    </FloorShell>
  );
};

export default InterceptHoldStation;
