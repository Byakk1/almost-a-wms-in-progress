import React, { useEffect, useState } from 'react';
import { Button, Spin } from 'antd';
import request, { isStaleError } from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { useI18n } from '../../../i18n';
import OrderScanLine from './OrderScanLine';
import type { OrderDetail, OrderItem } from './types';
import { V4DataTable, V4StatusPill, type V4Column } from '../../../components/v4';

interface Props {
  orderId: string;
  onCompleted: (orderNo: string) => void;
  onStale: () => void;
}

const PickPanel: React.FC<Props> = ({ orderId, onCompleted, onStale }) => {
  const { tr } = useI18n();
  const canPick = useCan('outbound.pick');
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [completing, setCompleting] = useState(false);

  useEffect(() => {
    let live = true;
    setOrder(null);
    request
      .get(`/outbound-orders/${orderId}`)
      .then((res: any) => {
        if (live) setOrder(res?.data ?? null);
      })
      .catch(() => {
        /* request.ts interceptor surfaces errors */
      });
    return () => {
      live = false;
    };
  }, [orderId]);

  if (!order) {
    return (
      <div className="text-center py-10">
        <Spin />
      </div>
    );
  }

  const remaining = order.items.reduce((s, i) => s + Math.max(0, i.requiredQty - i.pickedQty), 0);

  const complete = async () => {
    setCompleting(true);
    try {
      await request.post(`/outbound-orders/${order.id}/complete-picking`);
      onCompleted(order.orderNo);
    } catch (err) {
      if (isStaleError(err)) onStale();
    } finally {
      setCompleting(false);
    }
  };

  const columns: V4Column<OrderItem>[] = [
    {
      key: 'sku',
      title: 'SKU',
      width: 150,
      mono: true,
      render: (r) => (
        <code className="v4-mono text-[12px] bg-v4-elevated border border-v4-border text-v4-heading px-2 py-0.5 rounded-[8px]">
          {r.sku}
        </code>
      ),
    },
    {
      key: 'productName',
      title: tr('Product', '商品名称'),
      render: (r) => <span className="font-medium text-v4-ink">{r.productName}</span>,
    },
    {
      key: 'allocations',
      title: tr('Bin × Qty', '库位 × 数量'),
      width: 220,
      render: (r) =>
        (r.allocations ?? []).length > 0 ? (
          <div className="flex flex-col gap-1">
            {(r.allocations ?? []).map((a, idx) => (
              <div key={idx} className="text-[12px]">
                <code className="v4-mono bg-v4-elevated border border-v4-border px-1.5 py-0.5 rounded-[6px] text-v4-heading">
                  {a.locationCode ?? '—'}
                </code>{' '}
                × <span className="v4-mono font-semibold text-v4-ink">{a.qty}</span>
                {a.batchNo ? (
                  <span className="text-[11px] text-v4-muted v4-mono"> · {a.batchNo}</span>
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          <span className="text-v4-muted">—</span>
        ),
    },
    {
      key: 'requiredQty',
      title: tr('Req', '需求'),
      dataIndex: 'requiredQty',
      width: 75,
      align: 'right',
      mono: true,
    },
    {
      key: 'pickedQty',
      title: tr('Picked', '已拣'),
      width: 95,
      align: 'right',
      render: (r) =>
        r.pickedQty >= r.requiredQty ? (
          <V4StatusPill label={<span className="v4-mono">{r.pickedQty}</span>} tone="green" />
        ) : (
          <span className="v4-mono font-bold text-v4-amber">{r.pickedQty}</span>
        ),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] bg-v4-elevated border border-v4-border px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="v4-mono font-bold text-v4-heading">{order.orderNo}</span>
          <span className="text-v4-muted">·</span>
          <span className="text-v4-ink font-medium">{order.customerName}</span>
        </div>
        <V4StatusPill
          label={
            remaining > 0
              ? tr(`${remaining} left`, `待拣 ${remaining} 件`)
              : tr('Ready to Complete', '已拣齐')
          }
          tone={remaining > 0 ? 'amber' : 'green'}
        />
      </div>

      <OrderScanLine
        order={order}
        endpoint="pick"
        field="pickedQty"
        verb={tr('picked', '拣货')}
        disabled={!canPick}
        onScanned={(sku, pickedQty) =>
          setOrder(
            (prev) =>
              prev && {
                ...prev,
                items: prev.items.map((i) => (i.sku === sku ? { ...i, pickedQty } : i)),
              },
          )
        }
        onStale={onStale}
      />

      <V4DataTable<OrderItem>
        columns={columns}
        dataSource={order.items}
        rowKey="sku"
        pagination={false}
      />

      <Button
        type="primary"
        size="large"
        block
        loading={completing}
        disabled={remaining > 0 || !canPick}
        onClick={complete}
        style={{ height: 46 }}
      >
        {remaining > 0
          ? tr(`${remaining} unit(s) remaining`, `还差 ${remaining} 件`)
          : tr('Complete Picking', '完成拣货')}
      </Button>
    </div>
  );
};

export default PickPanel;
