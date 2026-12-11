import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Input, InputNumber, Table, Tag } from 'antd';
import type { InputRef } from 'antd';
import { useNavigate } from 'react-router-dom';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import FloorShell from './FloorShell';

interface UnclaimedRow {
  id: string;
  parcelNo: string;
  trackingNo: string;
  carrier?: string | null;
  weightKg?: number | string | null;
  tempLocationCode?: string | null;
  description?: string | null;
  status: string;
  createdAt: string;
}

const UnclaimedStation: React.FC = () => {
  const { tr } = useI18n();
  const navigate = useNavigate();
  const scanRef = useRef<InputRef>(null);

  const [trackingNo, setTrackingNo] = useState('');
  const [carrier, setCarrier] = useState('');
  const [weightKg, setWeightKg] = useState<number | null>(null);
  const [tempLocation, setTempLocation] = useState('HOLD-UC-01');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [recent, setRecent] = useState<UnclaimedRow[]>([]);

  const loadRecent = useCallback(async () => {
    try {
      const res: any = await request.get('/unclaimed', { params: { status: 'UNCLAIMED' } });
      setRecent(Array.isArray(res?.data) ? res.data : []);
    } catch {
      // handled by interceptor
    }
  }, []);

  useEffect(() => {
    loadRecent();
    setTimeout(() => scanRef.current?.focus(), 120);
  }, [loadRecent]);

  const handleSubmit = async () => {
    if (!trackingNo.trim()) {
      message.warning(tr('Scan or enter tracking number first', '请先扫描或输入无主包裹运单号'));
      scanRef.current?.focus();
      return;
    }
    setSubmitting(true);
    try {
      const res: any = await request.post('/unclaimed', {
        trackingNo: trackingNo.trim(),
        carrier: carrier.trim() || undefined,
        weightKg: weightKg ?? undefined,
        tempLocationCode: tempLocation.trim() || undefined,
        description: description.trim() || undefined,
      });
      message.success(
        tr(
          `Logged unclaimed parcel ${res?.data?.parcelNo}`,
          `已登记无主包裹 ${res?.data?.parcelNo}，等待客户认领`,
        ),
      );
      setTrackingNo('');
      setWeightKg(null);
      setDescription('');
      await loadRecent();
      setTimeout(() => scanRef.current?.focus(), 80);
    } catch {
      // handled by interceptor
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <FloorShell
      stationCode="S4"
      titleEn="Unclaimed & Return Intake"
      titleZh="无主件 / 退件收货工位"
      subtitleEn="Scan unknown incoming parcels into the Unclaimed Pool or jump to RMA return intake."
      subtitleZh="扫入无预报未知包裹并记录暂存库位进入认领池，或一键切换至 RMA 退件质检收货。"
      badge={<Tag color="orange">{recent.length} {tr('Pending', '待认领')}</Tag>}
      extra={
        <Button onClick={() => navigate('/document/return')}>
          {tr('Switch to RMA Returns', '切换至 RMA 退件收货')}
        </Button>
      }
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div
          className="lg:col-span-5 rounded-2xl p-5 border space-y-4"
          style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border)' }}
        >
          <div className="text-[15px] font-bold text-v4-heading">
            {tr('Scan Unclaimed Parcel', '扫码登记无主包裹')}
          </div>
          <div className="space-y-3">
            <div>
              <div className="text-[12px] font-semibold mb-1">{tr('Tracking No *', '快递运单号 *')}</div>
              <Input
                ref={scanRef}
                size="large"
                value={trackingNo}
                onChange={(e) => setTrackingNo(e.target.value)}
                onPressEnter={handleSubmit}
                placeholder={tr('Scan barcode and press Enter...', '扫描运单条码后回车提交…')}
                className="font-mono"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="text-[12px] font-semibold mb-1">{tr('Carrier', '承运商')}</div>
                <Input
                  value={carrier}
                  onChange={(e) => setCarrier(e.target.value)}
                  placeholder="UPS / Canada Post / FedEx"
                />
              </div>
              <div>
                <div className="text-[12px] font-semibold mb-1">{tr('Weight (kg)', '实测重量(kg)')}</div>
                <InputNumber
                  min={0}
                  step={0.1}
                  className="w-full"
                  value={weightKg}
                  onChange={(v) => setWeightKg(v)}
                />
              </div>
            </div>
            <div>
              <div className="text-[12px] font-semibold mb-1">{tr('Temp Hold Bin', '暂存库位')}</div>
              <Input
                value={tempLocation}
                onChange={(e) => setTempLocation(e.target.value)}
                placeholder="HOLD-UC-01"
                className="font-mono"
              />
            </div>
            <div>
              <div className="text-[12px] font-semibold mb-1">{tr('Appearance / Item Notes', '外观与内装描述')}</div>
              <Input.TextArea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={tr('Outer carton condition, visible SKU or sender label...', '外箱特征、可见 SKU 或发件人标签信息…')}
              />
            </div>
            <Button
              type="primary"
              size="large"
              block
              loading={submitting}
              onClick={handleSubmit}
            >
              {tr('Log into Unclaimed Pool', '确认登记入无主认领池')}
            </Button>
          </div>
        </div>

        <div
          className="lg:col-span-7 rounded-2xl p-5 border"
          style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between mb-3">
            <div className="text-[15px] font-bold text-v4-heading">
              {tr('Pending Unclaimed Pool', '当前待认领包裹队列')}
            </div>
            <Button size="small" onClick={loadRecent}>
              {tr('Refresh', '刷新')}
            </Button>
          </div>
          <Table
            rowKey="id"
            size="small"
            dataSource={recent}
            pagination={{ pageSize: 10 }}
            columns={[
              {
                title: tr('Parcel No', '无主单号'),
                dataIndex: 'parcelNo',
                render: (v: string) => <span className="font-mono font-bold">{v}</span>,
              },
              {
                title: tr('Tracking No', '运单号'),
                dataIndex: 'trackingNo',
                render: (v: string) => <span className="font-mono">{v}</span>,
              },
              { title: tr('Temp Bin', '暂存位'), dataIndex: 'tempLocationCode', render: (v) => v || '—' },
              { title: tr('Weight', '重量'), dataIndex: 'weightKg', render: (v) => (v ? `${v} kg` : '—') },
              {
                title: tr('Status', '状态'),
                dataIndex: 'status',
                render: (v: string) => <Tag color="orange">{v}</Tag>,
              },
            ]}
          />
        </div>
      </div>
    </FloorShell>
  );
};

export default UnclaimedStation;
