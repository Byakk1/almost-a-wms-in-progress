import React, { useState } from 'react';
import { Alert, Button, Input, InputNumber } from 'antd';
import { ScanOutlined, CheckCircleOutlined } from '@ant-design/icons';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import { V4Card, V4PageHeader, V4Segmented } from '../../components/v4';

type PdaMode = 'PICK' | 'PUTAWAY' | 'REPLENISH';

const PdaWorkbench: React.FC = () => {
  const { tr } = useI18n();
  const [mode, setMode] = useState<PdaMode>('PICK');
  const [targetId, setTargetId] = useState('');
  const [locationCode, setLocationCode] = useState('');
  const [sku, setSku] = useState('');
  const [qty, setQty] = useState<number>(1);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const handleSubmit = async () => {
    setFeedback(null);
    if (!targetId.trim()) {
      message.warning(tr('Please scan order no or task no first', '请先扫描出库单号 / 任务号'));
      return;
    }
    setSubmitting(true);
    try {
      if (mode === 'PICK') {
        if (!locationCode.trim() || !sku.trim()) {
          message.warning(tr('Both bin barcode and SKU are required for picking', '拣货必须扫描库位条码与商品 SKU'));
          return;
        }
        const res: any = await request.post(`/outbound-orders/${encodeURIComponent(targetId.trim())}/pick`, {
          sku: sku.trim(),
          qty,
          locationCode: locationCode.trim(),
        });
        const d = res?.data;
        const txt = tr(
          `Pick recorded: ${d?.sku} (${d?.pickedQty}/${d?.requiredQty})${d?.allPicked ? ' · Order fully picked' : ''}`,
          `拣货登记成功：${d?.sku}（${d?.pickedQty}/${d?.requiredQty}）${d?.allPicked ? ' · 整单已拣齐' : ''}`
        );
        setFeedback({ type: 'success', text: txt });
        message.success(txt);
      } else if (mode === 'PUTAWAY') {
        if (!locationCode.trim()) {
          message.warning(tr('Please scan destination bin barcode', '请扫描目标库位条码'));
          return;
        }
        await request.put(`/putaway-tasks/${encodeURIComponent(targetId.trim())}/putaway`, {
          locationId: locationCode.trim(),
          qty,
        });
        const txt = tr(
          `Putaway complete: Task ${targetId.trim()} -> ${locationCode.trim()} x ${qty}`,
          `上架完成：任务 ${targetId.trim()} → ${locationCode.trim()} × ${qty}`
        );
        setFeedback({ type: 'success', text: txt });
        message.success(txt);
      } else {
        await request.post(`/replenishment/${encodeURIComponent(targetId.trim())}/execute`, { movedQty: qty });
        const txt = tr(
          `Replenishment complete: Task ${targetId.trim()} x ${qty}`,
          `补货完成：任务 ${targetId.trim()} × ${qty}`
        );
        setFeedback({ type: 'success', text: txt });
        message.success(txt);
      }
      setSku('');
    } catch (e: any) {
      const msg = e?.response?.data?.message || tr('Operation failed; verify barcodes', '操作失败，请核对条码');
      setFeedback({ type: 'error', text: String(msg) });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('PDA Handheld Scan Workbench', 'PDA 移动扫码作业台')}
        subtitle={tr(
          'Touch-optimized single-column workflow for RF barcode scanners: pick bin verification, putaway & replenishment',
          '专为手持终端与扫码枪优化，支持拣货库位条码复核、上架与动态补货执行'
        )}
      />

      <div className="mx-auto max-w-[540px]">
        <V4Card className="space-y-5">
          <div className="flex justify-center">
            <V4Segmented
              value={mode}
              onChange={(v) => {
                setMode(v);
                setFeedback(null);
              }}
              options={[
                { value: 'PICK', label: tr('Scan Pick', '扫码拣货') },
                { value: 'PUTAWAY', label: tr('Scan Putaway', '扫码上架') },
                { value: 'REPLENISH', label: tr('Replenish', '执行补货') },
              ]}
            />
          </div>

          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block text-[12.5px] font-bold text-v4-heading">
                {mode === 'PICK'
                  ? tr('Outbound Order No (or ID)', '出库单号（或 ID）')
                  : mode === 'PUTAWAY'
                    ? tr('Putaway Task No (or ID)', '上架任务号（或 ID）')
                    : tr('Replenishment Task No (or ID)', '补货任务号（或 ID）')}
              </label>
              <Input
                size="large"
                prefix={<ScanOutlined />}
                placeholder={
                  mode === 'PICK'
                    ? tr('Scan order no, e.g. OUT-261217-0001', '扫描出库单号，如 OUT-261217-0001')
                    : mode === 'PUTAWAY'
                      ? tr('Scan putaway task no, e.g. PT-261217-0001', '扫描上架任务号，如 PT-261217-0001')
                      : tr('Scan replenishment task no, e.g. RP-261217-0001', '扫描补货任务号，如 RP-261217-0001')
                }
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                allowClear
                className="v4-mono"
              />
            </div>

            {mode !== 'REPLENISH' && (
              <div>
                <label className="mb-1.5 block text-[12.5px] font-bold text-v4-heading">
                  {mode === 'PICK'
                    ? tr('Bin Barcode Confirmation (Required)', '复核库位条码（强制校验）')
                    : tr('Target Bin Barcode', '目标库位条码')}
                </label>
                <Input
                  size="large"
                  prefix={<ScanOutlined />}
                  placeholder={tr('Scan bin code e.g. A-01-01', '扫描库位编码，如 A-01-01')}
                  value={locationCode}
                  onChange={(e) => setLocationCode(e.target.value)}
                  allowClear
                  className="v4-mono"
                />
              </div>
            )}

            {mode === 'PICK' && (
              <div>
                <label className="mb-1.5 block text-[12.5px] font-bold text-v4-heading">
                  {tr('Product SKU Barcode', '商品 SKU 条码')}
                </label>
                <Input
                  size="large"
                  prefix={<ScanOutlined />}
                  placeholder={tr('Scan product SKU', '扫描商品 SKU')}
                  value={sku}
                  onChange={(e) => setSku(e.target.value)}
                  onPressEnter={handleSubmit}
                  allowClear
                  className="v4-mono"
                />
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-[12.5px] font-bold text-v4-heading">
                {tr('Quantity', '作业数量')}
              </label>
              <InputNumber
                size="large"
                min={1}
                precision={0}
                value={qty}
                onChange={(v) => setQty(Number(v || 1))}
                style={{ width: '100%' }}
              />
            </div>

            {feedback && <Alert type={feedback.type} showIcon message={feedback.text} />}

            <Button
              type="primary"
              size="large"
              block
              icon={<CheckCircleOutlined />}
              loading={submitting}
              onClick={handleSubmit}
              style={{ height: 48, fontSize: 15 }}
            >
              {tr('Confirm Scan Submission', '确认提交扫码作业')}
            </Button>
          </div>
        </V4Card>
      </div>
    </div>
  );
};

export default PdaWorkbench;
