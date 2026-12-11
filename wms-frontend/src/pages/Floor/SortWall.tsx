import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Input, Select, Spin } from 'antd';
import { FloorShell, playScanTone } from './FloorShell';
import { V4Card, V4StatusPill } from '../../components/v4';
import { useI18n } from '../../i18n';
import request from '../../utils/request';
import { message } from '../../utils/feedback';

interface WaveOpt {
  id: string;
  waveNo: string;
  status: string;
  orderCount: number;
}

interface SortSlot {
  id: string;
  slotNo: number;
  outboundOrderId: string;
  orderNo: string;
  requiredQty: number;
  sortedQty: number;
  status: string;
}

interface SortBatch {
  id: string;
  batchNo: string;
  wallCode: string;
  status: string;
  slots: SortSlot[];
}

const SortWallStation: React.FC = () => {
  const { tr } = useI18n();
  const [waves, setWaves] = useState<WaveOpt[]>([]);
  const [waveId, setWaveId] = useState<string>('');
  const [wallCode, setWallCode] = useState('WALL-01');
  const [batch, setBatch] = useState<SortBatch | null>(null);
  const [loading, setLoading] = useState(false);
  const [scanCode, setScanCode] = useState('');
  const [scanning, setScanning] = useState(false);
  const [highlightSlot, setHighlightSlot] = useState<number | null>(null);
  const scanRef = useRef<any>(null);

  useEffect(() => {
    request
      .get('/waves', { params: { pageSize: 50 } })
      .then((res: any) => {
        const list = (Array.isArray(res?.data) ? res.data : []).filter(
          (w: WaveOpt) => w.status !== 'CANCELLED',
        );
        setWaves(list);
      })
      .catch(() => undefined);
  }, []);

  const loadWall = useCallback(async (id: string) => {
    if (!id) {
      setBatch(null);
      return;
    }
    setLoading(true);
    try {
      const res: any = await request.get(`/waves/${id}/sort-wall`);
      setBatch(res?.data ?? null);
    } catch {
      setBatch(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadWall(waveId);
  }, [waveId, loadWall]);

  const handleInitWall = async () => {
    if (!waveId) return;
    setLoading(true);
    try {
      const res: any = await request.post(`/waves/${waveId}/sort-wall`, { wallCode });
      setBatch(res?.data ?? null);
      message.success(tr('Sort wall initialized', '播种墙格口已初始化'));
      scanRef.current?.focus();
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  };

  const handleScan = async () => {
    const code = scanCode.trim();
    if (!waveId || !code || scanning) return;
    setScanning(true);
    try {
      const res: any = await request.post(`/waves/${waveId}/sort-wall/scan`, {
        skuOrBarcode: code,
      });
      const data = res?.data;
      playScanTone('ok');
      setHighlightSlot(data.slotNo);
      message.success(
        tr(
          `Put into Slot #${data.slotNo} (${data.orderNo}: ${data.sortedQty}/${data.requiredQty})`,
          `请投入 #${data.slotNo} 号格口（${data.orderNo}：${data.sortedQty}/${data.requiredQty}）`,
        ),
      );
      setScanCode('');
      await loadWall(waveId);
    } catch {
      playScanTone('err');
    } finally {
      setScanning(false);
      scanRef.current?.focus();
    }
  };

  return (
    <FloorShell
      stationCode="S8"
      titleEn="Secondary Sort Wall"
      titleZh="二次分拣（播种墙）"
      subtitleEn="Select a wave, bind cubbies, and scan each SKU to light up the target cubby slot"
      subtitleZh="选择波次并初始化播种墙格口，连续扫描 SKU 亮出目标格口号，齐套后直接转打包"
      badge={
        batch ? (
          <V4StatusPill
            label={`${batch.wallCode} · ${batch.status}`}
            tone={batch.status === 'COMPLETED' ? 'green' : 'primary'}
          />
        ) : undefined
      }
    >
      <V4Card>
        <div className="flex flex-wrap items-center gap-3">
          <Select
            size="large"
            showSearch
            optionFilterProp="label"
            value={waveId || undefined}
            onChange={(v) => {
              setHighlightSlot(null);
              setWaveId(v);
            }}
            placeholder={tr('Select Wave...', '选择要分拣的波次…')}
            style={{ width: 280 }}
            options={waves.map((w) => ({
              value: w.id,
              label: `${w.waveNo} (${w.orderCount} orders · ${w.status})`,
            }))}
          />
          <Input
            size="large"
            value={wallCode}
            onChange={(e) => setWallCode(e.target.value)}
            placeholder="WALL-01"
            style={{ width: 140 }}
          />
          {waveId && !batch && (
            <Button type="primary" size="large" onClick={handleInitWall} loading={loading}>
              {tr('Initialize Sort Wall', '初始化播种墙格口')}
            </Button>
          )}
          {batch && batch.status === 'OPEN' && (
            <>
              <Input
                ref={scanRef}
                autoFocus
                size="large"
                value={scanCode}
                onChange={(e) => setScanCode(e.target.value)}
                onPressEnter={handleScan}
                placeholder={tr('Scan SKU / Barcode to assign cubby...', '扫描商品 SKU / 条码亮出格口号…')}
                className="flex-1 min-w-[260px]"
                disabled={scanning}
              />
              <Button type="primary" size="large" onClick={handleScan} loading={scanning}>
                {tr('Sort Scan', '扫码投格')}
              </Button>
            </>
          )}
        </div>
      </V4Card>

      <Spin spinning={loading}>
        {batch && (
          <V4Card
            title={`${batch.batchNo} · ${batch.wallCode}`}
            subtitle={tr(`${batch.slots.length} cubby slots`, `共 ${batch.slots.length} 个分拣格口`)}
          >
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5">
              {batch.slots.map((slot) => {
                const isReady = slot.status === 'READY_TO_PACK' || slot.sortedQty >= slot.requiredQty;
                const isHit = highlightSlot === slot.slotNo;
                return (
                  <div
                    key={slot.id}
                    className="rounded-[16px] p-4 border-2 transition-all"
                    style={{
                      backgroundColor: isReady
                        ? 'var(--status-green-bg)'
                        : isHit
                          ? 'var(--primary-tint)'
                          : 'var(--bg-elevated)',
                      borderColor: isHit
                        ? 'var(--primary)'
                        : isReady
                          ? 'var(--status-green)'
                          : 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[22px] font-extrabold tabular-nums text-v4-heading">
                        #{slot.slotNo}
                      </span>
                      <V4StatusPill
                        label={isReady ? tr('Ready', '齐套') : `${slot.sortedQty}/${slot.requiredQty}`}
                        tone={isReady ? 'green' : 'amber'}
                        showDot={false}
                      />
                    </div>
                    <div className="mt-2 font-mono text-[12px] font-semibold text-v4-ink truncate">
                      {slot.orderNo}
                    </div>
                  </div>
                );
              })}
            </div>
          </V4Card>
        )}
      </Spin>
    </FloorShell>
  );
};

export default SortWallStation;
