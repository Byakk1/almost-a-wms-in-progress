import React, { useCallback, useEffect, useState } from 'react';
import { Button, Input, Table, Tag } from 'antd';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import FloorShell, { playScanTone } from './FloorShell';

const FIRST_MILE_STATUSES = ['PENDING', 'FIRST_MILE_RECEIVED', 'PACKED_LABELED'];

const FbaFirstMileStation: React.FC = () => {
  const { tr } = useI18n();
  const [scanCode, setScanCode] = useState('');
  const [rows, setRows] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);

  const loadQueue = useCallback(async () => {
    try {
      const res: any = await request.get('/fba/transfers');
      setRows((res?.data ?? []).filter((r: any) => FIRST_MILE_STATUSES.includes(r.status)));
    } catch {
      // handled by interceptor
    }
  }, []);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  const advance = async (row: any) => {
    setBusy(true);
    try {
      if (row.status === 'PENDING') {
        await request.post(`/fba/transfers/${row.id}/first-mile-receive`, {});
        message.success(tr(`${row.transferNo}: First-mile received`, `${row.transferNo} 头程收货完成`));
      } else if (row.status === 'FIRST_MILE_RECEIVED') {
        await request.post(`/fba/transfers/${row.id}/pack-label`, {});
        message.success(tr(`${row.transferNo}: Packed & labeled`, `${row.transferNo} 转运装箱贴标完成`));
      } else if (row.status === 'PACKED_LABELED') {
        await request.post(`/fba/transfers/${row.id}/first-mile-dispatch`, {});
        message.success(tr(`${row.transferNo}: First-mile dispatched`, `${row.transferNo} 头程签出完成`));
      }
      playScanTone('ok');
      loadQueue();
    } catch {
      playScanTone('err');
    } finally {
      setBusy(false);
    }
  };

  const handleScan = async () => {
    const code = scanCode.trim().toUpperCase();
    if (!code) return;
    const hit = rows.find(
      (r) =>
        r.transferNo.toUpperCase() === code ||
        (r.firstMileTrackingNo && r.firstMileTrackingNo.toUpperCase() === code),
    );
    if (!hit) {
      playScanTone('err');
      message.warning(tr(`No first-mile transfer matching ${code}`, `未找到待处理头程转运单：${code}`));
      return;
    }
    setScanCode('');
    await advance(hit);
  };

  return (
    <FloorShell
      stationCode="S14"
      titleEn="FBA First-Mile Operations"
      titleZh="FBA 头程作业工位"
      subtitleEn="Scan transfer or first-mile tracking to advance: Receive -> Pack/Label -> First-Mile Dispatch."
      subtitleZh="扫转运单号或头程运单号按状态自动推进：头程收货 → 转运装箱贴标 → 头程签出。"
      badge={<Tag color="cyan">{rows.length} {tr('Active', '待作业')}</Tag>}
    >
      <div className="space-y-4">
        <div className="rounded-2xl p-4 border flex gap-3" style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border)' }}>
          <Input
            autoFocus
            size="large"
            value={scanCode}
            onChange={(e) => setScanCode(e.target.value)}
            onPressEnter={handleScan}
            placeholder={tr('Scan FBAT-... or first-mile tracking and press Enter', '扫描 FBAT-... 或头程运单号回车推进下一环节')}
            className="font-mono"
          />
          <Button type="primary" size="large" loading={busy} onClick={handleScan}>
            {tr('Advance Step', '扫码推进')}
          </Button>
        </div>

        <div className="rounded-2xl p-4 border" style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border)' }}>
          <Table
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={rows}
            columns={[
              { title: tr('Transfer No', '转运单号'), dataIndex: 'transferNo', render: (v) => <span className="font-mono font-bold">{v}</span> },
              { title: 'FC', dataIndex: 'fcCode', render: (v) => <Tag color="blue">{v}</Tag> },
              { title: tr('1st-Mile Tracking', '头程运单'), dataIndex: 'firstMileTrackingNo', render: (v) => v || '—' },
              { title: tr('Boxes', '预报/实收'), render: (_, r) => `${r.expectedBoxes} / ${r.receivedBoxes}` },
              { title: tr('Status', '当前状态'), dataIndex: 'status', render: (v) => <Tag color="blue">{v}</Tag> },
              {
                title: tr('Next Step', '一键推进'),
                render: (_, r) => (
                  <Button size="small" type="primary" loading={busy} onClick={() => advance(r)}>
                    {r.status === 'PENDING'
                      ? tr('First-Mile Receive', '头程收货')
                      : r.status === 'FIRST_MILE_RECEIVED'
                        ? tr('Pack & Label', '装箱贴标')
                        : tr('First-Mile Dispatch', '头程签出')}
                  </Button>
                ),
              },
            ]}
          />
        </div>
      </div>
    </FloorShell>
  );
};

export default FbaFirstMileStation;
