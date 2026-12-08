import React, { useState } from 'react';
import { PageContainer } from '@ant-design/pro-components';
import { Alert, Button, Card, Input, InputNumber, Segmented, Space, Typography } from 'antd';
import { ScanOutlined, CheckCircleOutlined } from '@ant-design/icons';
import request from '../../utils/request';
import { message } from '../../utils/feedback';

type PdaMode = 'PICK' | 'PUTAWAY' | 'REPLENISH';

/**
 * P2-04: Mobile / Handheld PDA Scan-First Workbench.
 * Enforces bin barcode confirmation during picking (`locationCode`) and provides
 * single-column high-contrast touch inputs for handheld RF scanners.
 */
const PdaWorkbench: React.FC = () => {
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
      message.warning('请先扫描任务 / 订单 ID');
      return;
    }
    setSubmitting(true);
    try {
      if (mode === 'PICK') {
        if (!locationCode.trim() || !sku.trim()) {
          message.warning('拣货必须扫描库位条码与商品 SKU');
          return;
        }
        const res: any = await request.post(`/outbound-orders/${targetId.trim()}/pick`, {
          sku: sku.trim(),
          qty,
          locationCode: locationCode.trim(),
        });
        const d = res?.data;
        const txt = `拣货登记成功：${d?.sku}（${d?.pickedQty}/${d?.requiredQty}）${d?.allPicked ? ' · 整单已拣齐' : ''}`;
        setFeedback({ type: 'success', text: txt });
        message.success(txt);
      } else if (mode === 'PUTAWAY') {
        if (!locationCode.trim()) {
          message.warning('请扫描目标库位条码');
          return;
        }
        await request.put(`/putaway-tasks/${targetId.trim()}/putaway`, {
          locationId: locationCode.trim(),
          qty,
        });
        const txt = `上架完成：任务 ${targetId.trim()} → ${locationCode.trim()} × ${qty}`;
        setFeedback({ type: 'success', text: txt });
        message.success(txt);
      } else {
        await request.post(`/replenishment/${targetId.trim()}/execute`, { movedQty: qty });
        const txt = `补货完成：任务 ${targetId.trim()} × ${qty}`;
        setFeedback({ type: 'success', text: txt });
        message.success(txt);
      }
      setSku('');
    } catch (e: any) {
      const msg = e?.response?.data?.message || '操作失败，请核对条码';
      setFeedback({ type: 'error', text: String(msg) });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PageContainer
      header={{
        title: 'PDA 移动扫码作业台',
        subTitle: '专为手持终端与扫码枪优化，支持拣货库位条码复核、上架与动态补货执行',
      }}
    >
      <div style={{ maxWidth: 520, margin: '0 auto' }}>
        <Card>
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Segmented
              block
              size="large"
              value={mode}
              onChange={(v) => {
                setMode(v as PdaMode);
                setFeedback(null);
              }}
              options={[
                { label: '扫码拣货（复核库位）', value: 'PICK' },
                { label: '扫码上架', value: 'PUTAWAY' },
                { label: '执行补货', value: 'REPLENISH' },
              ]}
            />

            <div>
              <Typography.Text strong>
                {mode === 'PICK' ? '出库单 ID' : mode === 'PUTAWAY' ? '上架任务 ID' : '补货任务 ID'}
              </Typography.Text>
              <Input
                size="large"
                prefix={<ScanOutlined />}
                placeholder="扫描或输入单据 / 任务 ID"
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                allowClear
                className="mt-1 wms-mono"
              />
            </div>

            {mode !== 'REPLENISH' && (
              <div>
                <Typography.Text strong>
                  {mode === 'PICK' ? '复核库位条码（强制校验）' : '目标库位条码'}
                </Typography.Text>
                <Input
                  size="large"
                  prefix={<ScanOutlined />}
                  placeholder="扫描库位编码，如 A-01-01"
                  value={locationCode}
                  onChange={(e) => setLocationCode(e.target.value)}
                  allowClear
                  className="mt-1 wms-mono"
                />
              </div>
            )}

            {mode === 'PICK' && (
              <div>
                <Typography.Text strong>商品 SKU 条码</Typography.Text>
                <Input
                  size="large"
                  prefix={<ScanOutlined />}
                  placeholder="扫描商品 SKU"
                  value={sku}
                  onChange={(e) => setSku(e.target.value)}
                  onPressEnter={handleSubmit}
                  allowClear
                  className="mt-1 wms-mono"
                />
              </div>
            )}

            <div>
              <Typography.Text strong>作业数量</Typography.Text>
              <div>
                <InputNumber
                  size="large"
                  min={1}
                  precision={0}
                  value={qty}
                  onChange={(v) => setQty(Number(v || 1))}
                  style={{ width: '100%' }}
                  className="mt-1"
                />
              </div>
            </div>

            {feedback && <Alert type={feedback.type} showIcon message={feedback.text} />}

            <Button
              type="primary"
              size="large"
              block
              icon={<CheckCircleOutlined />}
              loading={submitting}
              onClick={handleSubmit}
              style={{ height: 48, fontSize: 16 }}
            >
              确认提交扫码作业
            </Button>
          </Space>
        </Card>
      </div>
    </PageContainer>
  );
};

export default PdaWorkbench;
