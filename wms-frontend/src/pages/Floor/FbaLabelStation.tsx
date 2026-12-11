import React, { useCallback, useEffect, useState } from 'react';
import { Button, Input, Table, Tag } from 'antd';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import FloorShell, { playScanTone } from './FloorShell';

const FbaLabelStation: React.FC = () => {
  const { tr } = useI18n();
  const [scanCode, setScanCode] = useState('');
  const [orders, setOrders] = useState<any[]>([]);
  const [transfers, setTransfers] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);

  const loadQueues = useCallback(async () => {
    try {
      const [oRes, tRes]: any[] = await Promise.all([
        request.get('/fba/orders', { params: { status: 'PACKED' } }),
        request.get('/fba/transfers', { params: { status: 'FIRST_MILE_RECEIVED' } }),
      ]);
      setOrders(Array.isArray(oRes?.data) ? oRes.data : []);
      setTransfers(Array.isArray(tRes?.data) ? tRes.data : []);
    } catch {
      // handled by interceptor
    }
  }, []);

  useEffect(() => {
    loadQueues();
  }, [loadQueues]);

  const verifyOrder = async (id: string, orderNo: string) => {
    setBusy(true);
    try {
      await request.post(`/fba/orders/${id}/verify-labels`, { verifyAll: true });
      playScanTone('ok');
      message.success(tr(`Labels verified for ${orderNo}`, `FBA 订单 ${orderNo} FNSKU 与箱唛核验完成`));
      loadQueues();
    } catch {
      playScanTone('err');
    } finally {
      setBusy(false);
    }
  };

  const labelTransfer = async (id: string, transferNo: string) => {
    setBusy(true);
    try {
      await request.post(`/fba/transfers/${id}/pack-label`, {});
      playScanTone('ok');
      message.success(tr(`Transfer ${transferNo} labeled`, `FBA 转运单 ${transferNo} 装箱贴标完成`));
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
      await verifyOrder(hitOrder.id, hitOrder.orderNo);
      return;
    }
    const hitTr = transfers.find((t) => t.transferNo.toUpperCase() === code);
    if (hitTr) {
      setScanCode('');
      await labelTransfer(hitTr.id, hitTr.transferNo);
      return;
    }
    playScanTone('err');
    message.warning(tr(`No pending FBA order or transfer matching ${code}`, `未找到待贴标单据：${code}`));
  };

  return (
    <FloorShell
      stationCode="S13"
      titleEn="FBA Label Verification"
      titleZh="FBA 贴标核验工位"
      subtitleEn="Scan FBA Order No or Transfer No to verify FNSKU & Amazon box labels."
      subtitleZh="扫描 FBA 订单号（FBAO-...）或转运单号（FBAT-...）核验 FNSKU 商品标与 Amazon 外箱箱唛。"
      badge={<Tag color="blue">{orders.length + transfers.length} {tr('To Label', '待贴标')}</Tag>}
    >
      <div className="space-y-5">
        <div className="rounded-2xl p-4 border flex gap-3" style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border)' }}>
          <Input
            autoFocus
            size="large"
            value={scanCode}
            onChange={(e) => setScanCode(e.target.value)}
            onPressEnter={handleScan}
            placeholder={tr('Scan FBAO-... or FBAT-... and press Enter', '扫描 FBAO-... 或 FBAT-... 回车一键核验贴标')}
            className="font-mono"
          />
          <Button type="primary" size="large" loading={busy} onClick={handleScan}>
            {tr('Verify Labels', '确认贴标')}
          </Button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="rounded-2xl p-4 border" style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border)' }}>
            <div className="text-[14px] font-bold mb-3">{tr('FBA Orders Awaiting Labeling', '待贴标 FBA 订单')}</div>
            <Table
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={orders}
              columns={[
                { title: tr('Order No', '单号'), dataIndex: 'orderNo', render: (v) => <span className="font-mono font-bold">{v}</span> },
                { title: 'FC', dataIndex: 'fcCode', render: (v) => <Tag color="blue">{v}</Tag> },
                { title: tr('Cartons', '箱数'), dataIndex: 'totalCartons' },
                {
                  title: tr('Action', '操作'),
                  render: (_, r) => (
                    <Button size="small" type="primary" loading={busy} onClick={() => verifyOrder(r.id, r.orderNo)}>
                      {tr('Verify', '核验贴标')}
                    </Button>
                  ),
                },
              ]}
            />
          </div>

          <div className="rounded-2xl p-4 border" style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border)' }}>
            <div className="text-[14px] font-bold mb-3">{tr('FBA Transfers Awaiting Labeling', '待贴标 FBA 转运单')}</div>
            <Table
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={transfers}
              columns={[
                { title: tr('Transfer No', '转运单号'), dataIndex: 'transferNo', render: (v) => <span className="font-mono font-bold">{v}</span> },
                { title: 'FC', dataIndex: 'fcCode', render: (v) => <Tag color="blue">{v}</Tag> },
                { title: tr('Boxes', '箱数'), dataIndex: 'receivedBoxes' },
                {
                  title: tr('Action', '操作'),
                  render: (_, r) => (
                    <Button size="small" type="primary" loading={busy} onClick={() => labelTransfer(r.id, r.transferNo)}>
                      {tr('Pack & Label', '装箱贴标')}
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

export default FbaLabelStation;
