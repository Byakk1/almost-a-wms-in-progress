import React, { useCallback, useEffect, useState } from 'react';
import { Button, Input, Space, Table, Tag } from 'antd';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import FloorShell, { playScanTone } from './FloorShell';

const FbaLastMileStation: React.FC = () => {
  const { tr } = useI18n();
  const [scanCode, setScanCode] = useState('');
  const [carrier, setCarrier] = useState('Amazon LTL');
  const [trackingNo, setTrackingNo] = useState('');
  const [orders, setOrders] = useState<any[]>([]);
  const [transfers, setTransfers] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);

  const loadQueues = useCallback(async () => {
    try {
      const [oRes, tRes]: any[] = await Promise.all([
        request.get('/fba/orders'),
        request.get('/fba/transfers'),
      ]);
      setOrders((oRes?.data ?? []).filter((o: any) => ['PACKED', 'LABELED'].includes(o.status)));
      setTransfers(
        (tRes?.data ?? []).filter((t: any) =>
          ['PACKED_LABELED', 'FIRST_MILE_DISPATCHED', 'LAST_MILE_RECEIVED'].includes(t.status),
        ),
      );
    } catch {
      // handled by interceptor
    }
  }, []);

  useEffect(() => {
    loadQueues();
  }, [loadQueues]);

  const dispatchOrder = async (row: any) => {
    const trk = trackingNo.trim() || `${row.orderNo}-TRK`;
    setBusy(true);
    try {
      await request.post(`/fba/orders/${row.id}/dispatch`, {
        carrier: carrier.trim() || 'Amazon LTL',
        trackingNo: trk,
      });
      playScanTone('ok');
      message.success(tr(`FBA order ${row.orderNo} dispatched`, `FBA 订单 ${row.orderNo} 签出成功并扣减库存`));
      setTrackingNo('');
      loadQueues();
    } catch {
      playScanTone('err');
    } finally {
      setBusy(false);
    }
  };

  const advanceTransfer = async (row: any) => {
    setBusy(true);
    try {
      if (row.status === 'FIRST_MILE_DISPATCHED') {
        await request.post(`/fba/transfers/${row.id}/last-mile-receive`, {});
        message.success(tr(`${row.transferNo}: Last-mile received`, `${row.transferNo} 尾程收货完成`));
      } else {
        await request.post(`/fba/transfers/${row.id}/last-mile-dispatch`, {
          carrier: carrier.trim() || 'Amazon LTL',
          trackingNo: trackingNo.trim() || `${row.transferNo}-LM`,
        });
        message.success(tr(`${row.transferNo}: Last-mile dispatched`, `${row.transferNo} 尾程签出发往 ${row.fcCode}`));
        setTrackingNo('');
      }
      playScanTone('ok');
      loadQueues();
    } catch {
      playScanTone('err');
    } finally {
      setBusy(false);
    }
  };

  const handleScan = async () => {
    const code = scanCode.trim().toUpperCase();
    if (!code) return;
    const hitOrder = orders.find((o) => o.orderNo.toUpperCase() === code);
    if (hitOrder) {
      setScanCode('');
      await dispatchOrder(hitOrder);
      return;
    }
    const hitTr = transfers.find((t) => t.transferNo.toUpperCase() === code);
    if (hitTr) {
      setScanCode('');
      await advanceTransfer(hitTr);
      return;
    }
    playScanTone('err');
    message.warning(tr(`No ready FBA order or transfer matching ${code}`, `未找到待尾程作业单据：${code}`));
  };

  return (
    <FloorShell
      stationCode="S15"
      titleEn="FBA Last-Mile & Dispatch"
      titleZh="FBA 尾程与签出工位"
      subtitleEn="Scan FBA Order No (FBAO-...) or Transfer No (FBAT-...) to execute last-mile receive or FC dispatch."
      subtitleZh="扫描 FBA 订单号或转运单号，自动执行尾程收货、尾程签出（含同仓直派）或 FBA 订单签出扣库存。"
      badge={<Tag color="green">{orders.length + transfers.length} {tr('Ready', '待签出')}</Tag>}
    >
      <div className="space-y-5">
        <div className="rounded-2xl p-4 border space-y-3" style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border)' }}>
          <Space wrap className="w-full">
            <Input
              autoFocus
              size="large"
              style={{ width: 320 }}
              value={scanCode}
              onChange={(e) => setScanCode(e.target.value)}
              onPressEnter={handleScan}
              placeholder={tr('Scan FBAO-... or FBAT-...', '扫描 FBAO-... 或 FBAT-...')}
              className="font-mono"
            />
            <Input
              size="large"
              style={{ width: 200 }}
              value={carrier}
              onChange={(e) => setCarrier(e.target.value)}
              placeholder={tr('Carrier / LTL', '承运商 / 卡派')}
            />
            <Input
              size="large"
              style={{ width: 220 }}
              value={trackingNo}
              onChange={(e) => setTrackingNo(e.target.value)}
              placeholder={tr('Tracking / PRO (optional)', '运单号 / PRO 号(可选)')}
              className="font-mono"
            />
            <Button type="primary" size="large" loading={busy} onClick={handleScan}>
              {tr('Execute Scan', '扫码执行')}
            </Button>
          </Space>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="rounded-2xl p-4 border" style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border)' }}>
            <div className="text-[14px] font-bold mb-3">{tr('FBA Orders Ready to Dispatch', '待签出 FBA 订单')}</div>
            <Table
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={orders}
              columns={[
                { title: tr('Order No', '单号'), dataIndex: 'orderNo', render: (v) => <span className="font-mono font-bold">{v}</span> },
                { title: 'FC', dataIndex: 'fcCode', render: (v) => <Tag color="blue">{v}</Tag> },
                { title: tr('Status', '状态'), dataIndex: 'status', render: (v) => <Tag color="geekblue">{v}</Tag> },
                {
                  title: tr('Action', '签出'),
                  render: (_, r) => (
                    <Button size="small" type="primary" loading={busy} onClick={() => dispatchOrder(r)}>
                      {tr('Dispatch', '签出')}
                    </Button>
                  ),
                },
              ]}
            />
          </div>

          <div className="rounded-2xl p-4 border" style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border)' }}>
            <div className="text-[14px] font-bold mb-3">{tr('FBA Transfers Ready for Last-Mile', '待尾程收货 / 签出转运单')}</div>
            <Table
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={transfers}
              columns={[
                { title: tr('Transfer No', '转运单号'), dataIndex: 'transferNo', render: (v) => <span className="font-mono font-bold">{v}</span> },
                { title: 'FC', dataIndex: 'fcCode', render: (v) => <Tag color="blue">{v}</Tag> },
                { title: tr('Status', '状态'), dataIndex: 'status', render: (v) => <Tag color="blue">{v}</Tag> },
                {
                  title: tr('Action', '操作'),
                  render: (_, r) => (
                    <Button size="small" type="primary" loading={busy} onClick={() => advanceTransfer(r)}>
                      {r.status === 'FIRST_MILE_DISPATCHED'
                        ? tr('Last-Mile Receive', '尾程收货')
                        : tr('Last-Mile Dispatch', '尾程签出')}
                    </Button>
                  ),
                },
              ]}
            />
          </div>
        </div>
      </div>
    </FloorShell>
  );
};

export default FbaLastMileStation;
