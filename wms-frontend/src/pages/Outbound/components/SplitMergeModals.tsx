import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Empty, Input, InputNumber, Modal, Radio, Space, Spin, Table, Tag } from 'antd';
import { MergeCellsOutlined, SplitCellsOutlined } from '@ant-design/icons';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';

interface MergeCandidateGroup {
  mergeKey: string;
  customerCode: string;
  customerName: string;
  warehouseCode: string;
  recipientName: string;
  recipientAddress1: string;
  recipientCity?: string | null;
  recipientZip?: string | null;
  carrier?: string | null;
  orderCount: number;
  totalPieces: number;
  orders: Array<{
    id: string;
    orderNo: string;
    customerRef?: string | null;
    totalQty: number;
  }>;
}

export const SmartMergeModal: React.FC<{
  open: boolean;
  onClose: () => void;
  onMerged: () => void;
}> = ({ open, onClose, onMerged }) => {
  const { tr } = useI18n();
  const [loading, setLoading] = useState(false);
  const [mergingKey, setMergingKey] = useState<string | null>(null);
  const [groups, setGroups] = useState<MergeCandidateGroup[]>([]);

  const loadCandidates = useCallback(async () => {
    setLoading(true);
    try {
      const res: any = await request.get('/outbound-orders/merge-candidates');
      setGroups(Array.isArray(res?.data) ? res.data : []);
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void loadCandidates();
  }, [open, loadCandidates]);

  const handleMergeGroup = async (g: MergeCandidateGroup) => {
    setMergingKey(g.mergeKey);
    try {
      const res: any = await request.post('/outbound-orders/merge', {
        orderIds: g.orders.map((o) => o.id),
      });
      const mergedNo = res?.data?.mergedOrder?.orderNo ?? '';
      message.success(
        tr(
          `Merged ${g.orderCount} orders into ${mergedNo}`,
          `已合并 ${g.orderCount} 张订单为 ${mergedNo}`,
        ),
      );
      onMerged();
      await loadCandidates();
    } catch {
      // handled by interceptor
    } finally {
      setMergingKey(null);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={<Button onClick={onClose}>{tr('Close', '关闭')}</Button>}
      width={780}
      title={
        <span className="inline-flex items-center gap-2">
          <MergeCellsOutlined />
          <span>{tr('Smart Order Merge Candidates', '智能合单推荐（同客户 / 同仓 / 同收件地址）')}</span>
        </span>
      }
      destroyOnHidden
    >
      <Spin spinning={loading}>
        {groups.length === 0 ? (
          <Empty
            description={tr(
              'No mergeable PENDING orders with identical customer, warehouse, and recipient address found.',
              '当前暂无同客户、同仓且同收件地址的待处理可合并订单。',
            )}
          />
        ) : (
          <Table<MergeCandidateGroup>
            rowKey="mergeKey"
            size="small"
            dataSource={groups}
            pagination={false}
            columns={[
              {
                title: tr('Customer / Warehouse', '客户 / 仓库'),
                render: (_, g) => (
                  <div className="text-[12px]">
                    <div className="font-semibold">{g.customerCode || g.customerName}</div>
                    <div className="text-v4-muted">{g.warehouseCode}</div>
                  </div>
                ),
              },
              {
                title: tr('Recipient & Address', '收件人与地址'),
                render: (_, g) => (
                  <div className="text-[12px]">
                    <div className="font-semibold">{g.recipientName}</div>
                    <div className="text-v4-muted truncate max-w-[240px]">
                      {[g.recipientAddress1, g.recipientCity, g.recipientZip].filter(Boolean).join(', ')}
                    </div>
                  </div>
                ),
              },
              {
                title: tr('Orders', '待合单号'),
                render: (_, g) => (
                  <Space wrap size={4}>
                    {g.orders.map((o) => (
                      <Tag key={o.id} className="v4-mono">
                        {o.orderNo} ({o.totalQty})
                      </Tag>
                    ))}
                  </Space>
                ),
              },
              {
                title: tr('Action', '操作'),
                width: 120,
                render: (_, g) => (
                  <Button
                    type="primary"
                    size="small"
                    icon={<MergeCellsOutlined />}
                    loading={mergingKey === g.mergeKey}
                    onClick={() => void handleMergeGroup(g)}
                  >
                    {tr('Merge', '一键合单')}
                  </Button>
                ),
              },
            ]}
          />
        )}
      </Spin>
    </Modal>
  );
};

export interface SplitOrderItemInput {
  productId: string;
  sku?: string;
  productName?: string;
  requiredQty: number;
}

export const SplitOrderModal: React.FC<{
  open: boolean;
  orderId: string | null;
  orderNo: string;
  items: SplitOrderItemInput[];
  onClose: () => void;
  onSplitSuccess: () => void;
}> = ({ open, orderId, orderNo, items, onClose, onSplitSuccess }) => {
  const { tr } = useI18n();
  const [mode, setMode] = useState<'PARTIAL_STOCK' | 'MANUAL'>('PARTIAL_STOCK');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [group1Qty, setGroup1Qty] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!open) return;
    const init: Record<string, number> = {};
    for (const it of items) {
      init[it.productId] = Math.max(1, Math.floor(it.requiredQty / 2));
    }
    setGroup1Qty(init);
    setReason('');
  }, [open, items]);

  const handleSubmit = async () => {
    if (!orderId) return;
    setSubmitting(true);
    try {
      if (mode === 'PARTIAL_STOCK') {
        const res: any = await request.post(`/outbound-orders/${orderId}/split`, {
          mode: 'PARTIAL_STOCK',
          reason: reason.trim() || undefined,
        });
        const childNos = (res?.data?.children ?? []).map((c: any) => c.orderNo).join(', ');
        message.success(
          tr(`Split ${orderNo} into ${childNos}`, `已按现货/缺货拆分为子单：${childNos}`),
        );
      } else {
        const g1: Array<{ productId: string; qty: number }> = [];
        const g2: Array<{ productId: string; qty: number }> = [];
        for (const it of items) {
          const q1 = Math.max(0, Math.min(it.requiredQty, Number(group1Qty[it.productId] ?? 0)));
          const q2 = it.requiredQty - q1;
          if (q1 > 0) g1.push({ productId: it.productId, qty: q1 });
          if (q2 > 0) g2.push({ productId: it.productId, qty: q2 });
        }
        if (g1.length === 0 || g2.length === 0) {
          message.error(
            tr('Both Child -S1 and Child -S2 must contain at least 1 unit.', '子单 1 与子单 2 均须至少包含 1 件商品。'),
          );
          setSubmitting(false);
          return;
        }
        const res: any = await request.post(`/outbound-orders/${orderId}/split`, {
          mode: 'MANUAL',
          groups: [{ items: g1 }, { items: g2 }],
          reason: reason.trim() || undefined,
        });
        const childNos = (res?.data?.children ?? []).map((c: any) => c.orderNo).join(', ');
        message.success(tr(`Split ${orderNo} into ${childNos}`, `已拆分为子单：${childNos}`));
      }
      onClose();
      onSplitSuccess();
    } catch {
      // handled by interceptor
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      onOk={() => void handleSubmit()}
      confirmLoading={submitting}
      okText={tr('Confirm Split', '确认拆单')}
      width={620}
      title={
        <span className="inline-flex items-center gap-2">
          <SplitCellsOutlined />
          <span>{tr(`Split Outbound Order · ${orderNo}`, `出库单拆单 · ${orderNo}`)}</span>
        </span>
      }
      destroyOnHidden
    >
      <div className="space-y-4">
        <Alert
          type="info"
          showIcon
          message={tr(
            'Pre-pick safety: If the order is ALLOCATED, existing stock reservations & prepaid holds are atomically released before creating child orders.',
            '零漂移防呆：仅待处理或已分配（未入波次/未拣货）单据允许拆单；若已分配预占，系统将在同一事务内自动释放原库存预占与资金冻结后再生成子单。',
          )}
        />

        <Radio.Group
          value={mode}
          onChange={(e) => setMode(e.target.value)}
          options={[
            { value: 'PARTIAL_STOCK', label: tr('Auto Split by Live Stock (In-Stock vs Backorder)', '按实时库存自动拆现货 / 缺货子单') },
            { value: 'MANUAL', label: tr('Manual Split into 2 Child Orders', '手动按数量拆分为 2 个子单') },
          ]}
        />

        {mode === 'MANUAL' && (
          <Table<SplitOrderItemInput>
            rowKey="productId"
            size="small"
            pagination={false}
            dataSource={items}
            columns={[
              { title: 'SKU', dataIndex: 'sku', render: (v) => <span className="v4-mono font-semibold">{v}</span> },
              { title: tr('Total', '原需求'), dataIndex: 'requiredQty', width: 75 },
              {
                title: tr('Child -S1 Qty', '子单 1 数量'),
                width: 130,
                render: (_, it) => (
                  <InputNumber
                    size="small"
                    min={0}
                    max={it.requiredQty}
                    precision={0}
                    value={group1Qty[it.productId] ?? 0}
                    onChange={(v) =>
                      setGroup1Qty((prev) => ({ ...prev, [it.productId]: Number(v ?? 0) }))
                    }
                  />
                ),
              },
              {
                title: tr('Child -S2 Qty', '子单 2 数量'),
                width: 100,
                render: (_, it) => (
                  <span className="v4-mono font-semibold">
                    {Math.max(0, it.requiredQty - Number(group1Qty[it.productId] ?? 0))}
                  </span>
                ),
              },
            ]}
          />
        )}

        <Input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={tr('Split reason (optional)', '拆单备注原因（选填）')}
        />
      </div>
    </Modal>
  );
};
