import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, Modal, Select, Space, Table, Tag } from 'antd';
import dayjs from 'dayjs';
import { V4Card, V4PageHeader, IconPlus, IconRefresh } from '../../../components/v4';
import { useI18n } from '../../../i18n';
import { useCan } from '../../../router/permissions';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';

interface InterceptRow {
  id: string;
  interceptNo: string;
  interceptType: string;
  status: string;
  reason?: string | null;
  logisticsRef?: string | null;
  restocked: boolean;
  createdAt: string;
  completedAt?: string | null;
  outboundOrder: {
    id: string;
    orderNo: string;
    status: string;
    carrier?: string | null;
    trackingNo?: string | null;
    customer?: { name: string };
  };
}

const STATUS_COLOR: Record<string, string> = {
  REQUESTED: 'orange',
  LOGISTICS_NOTIFIED: 'blue',
  WAREHOUSE_HOLDING: 'purple',
  COMPLETED: 'green',
  FAILED: 'red',
  CANCELLED: 'default',
};

const OrderIntercepts: React.FC = () => {
  const { tr } = useI18n();
  const canCreate = useCan('intercept.create');
  const canOperate = useCan('intercept.operate');
  const canCancel = useCan('intercept.cancel');

  const [rows, setRows] = useState<InterceptRow[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [notifyTarget, setNotifyTarget] = useState<InterceptRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();
  const [notifyForm] = Form.useForm();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res: any = await request.get('/intercepts', {
        params: {
          status: statusFilter || undefined,
          q: q.trim() || undefined,
          pageSize: 50,
        },
      });
      setRows(Array.isArray(res?.data) ? res.data : []);
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, [statusFilter, q]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCreate = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      await request.post('/intercepts', {
        orderNo: values.orderNo?.trim() || undefined,
        trackingNo: values.trackingNo?.trim() || undefined,
        interceptType: values.interceptType,
        reason: values.reason.trim(),
      });
      message.success(tr('Intercept request created', '拦截单创建成功'));
      setCreateOpen(false);
      form.resetFields();
      await load();
    } catch {
      // handled by interceptor
    } finally {
      setSaving(false);
    }
  };

  const handleNotifyLogistics = async () => {
    if (!notifyTarget) return;
    const values = await notifyForm.validateFields();
    setSaving(true);
    try {
      await request.post(`/intercepts/${notifyTarget.id}/logistics-notify`, {
        logisticsRef: values.logisticsRef?.trim() || undefined,
        remark: values.remark?.trim() || undefined,
      });
      message.success(tr('Logistics intercept notified', '已下发物流拦截指令'));
      setNotifyTarget(null);
      notifyForm.resetFields();
      await load();
    } catch {
      // handled by interceptor
    } finally {
      setSaving(false);
    }
  };

  const handleAction = async (id: string, action: 'hold' | 'complete' | 'cancel') => {
    try {
      await request.post(`/intercepts/${id}/${action}`, {});
      message.success(tr('Intercept status updated', '拦截状态已更新'));
      await load();
    } catch {
      // handled by interceptor
    }
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Order & Carrier Intercepts', '订单与物流拦截管理')}
        subtitle={tr(
          'Initiate warehouse or carrier intercepts, dispatch logistics holds, and track physical completion & restock',
          '发起仓内/物流拦截、下发承运商拦截指令并跟踪仓内找货核销回库',
        )}
        extra={
          <Space>
            {canCreate && (
              <button
                type="button"
                onClick={() => {
                  form.resetFields();
                  form.setFieldsValue({ interceptType: 'WAREHOUSE_ONLY' });
                  setCreateOpen(true);
                }}
                className="v4-btn-primary"
              >
                <IconPlus />
                <span>{tr('New Intercept', '新建拦截单')}</span>
              </button>
            )}
            <button type="button" onClick={load} disabled={loading} className="v4-btn-ghost">
              <IconRefresh className={loading ? 'animate-spin' : ''} />
              <span>{tr('Refresh', '刷新')}</span>
            </button>
          </Space>
        }
      />

      <V4Card>
        <div className="flex flex-wrap items-center gap-3 mb-4">
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onPressEnter={load}
            placeholder={tr('Search intercept no / order no / tracking no...', '搜索拦截单号 / 出库单号 / 跟踪号…')}
            style={{ width: 280 }}
          />
          <Select
            value={statusFilter}
            onChange={(v) => setStatusFilter(v)}
            style={{ width: 200 }}
            options={[
              { value: '', label: tr('All Statuses', '全部状态') },
              { value: 'REQUESTED', label: 'REQUESTED' },
              { value: 'LOGISTICS_NOTIFIED', label: 'LOGISTICS_NOTIFIED' },
              { value: 'WAREHOUSE_HOLDING', label: 'WAREHOUSE_HOLDING' },
              { value: 'COMPLETED', label: 'COMPLETED' },
              { value: 'CANCELLED', label: 'CANCELLED' },
            ]}
          />
          <Button onClick={load}>{tr('Query', '查询')}</Button>
        </div>

        <Table
          rowKey="id"
          size="small"
          loading={loading}
          dataSource={rows}
          pagination={{ pageSize: 20 }}
          columns={[
            { title: tr('Intercept No', '拦截单号'), dataIndex: 'interceptNo', render: (v: string) => <span className="font-mono font-semibold">{v}</span> },
            { title: tr('Order No', '出库单号'), render: (_: unknown, r: InterceptRow) => <span className="font-mono">{r.outboundOrder.orderNo}</span> },
            { title: tr('Tracking No', '跟踪号'), render: (_: unknown, r: InterceptRow) => r.outboundOrder.trackingNo || '—' },
            { title: tr('Type', '拦截类型'), dataIndex: 'interceptType', render: (v: string) => <Tag>{v}</Tag> },
            {
              title: tr('Status', '拦截状态'),
              dataIndex: 'status',
              render: (v: string) => <Tag color={STATUS_COLOR[v] || 'default'}>{v}</Tag>,
            },
            {
              title: tr('Order Status', '订单状态'),
              render: (_: unknown, r: InterceptRow) => <Tag>{r.outboundOrder.status}</Tag>,
            },
            { title: tr('Restocked', '释放库存'), dataIndex: 'restocked', render: (v: boolean) => (v ? <Tag color="green">YES</Tag> : '—') },
            { title: tr('Reason', '原因'), dataIndex: 'reason', ellipsis: true },
            { title: tr('Created', '创建时间'), dataIndex: 'createdAt', render: (v: string) => dayjs(v).format('MM-DD HH:mm') },
            {
              title: tr('Actions', '操作'),
              key: 'actions',
              render: (_: unknown, r: InterceptRow) => {
                const active = ['REQUESTED', 'LOGISTICS_NOTIFIED', 'WAREHOUSE_HOLDING'].includes(r.status);
                if (!active) return '—';
                return (
                  <Space size={4}>
                    {r.status === 'REQUESTED' && (
                      <Button
                        size="small"
                        onClick={() => {
                          notifyForm.resetFields();
                          setNotifyTarget(r);
                        }}
                      >
                        {tr('Logistics Intercept', '物流拦截')}
                      </Button>
                    )}
                    {canOperate && r.status !== 'WAREHOUSE_HOLDING' && (
                      <Button size="small" onClick={() => handleAction(r.id, 'hold')}>
                        {tr('Hold', '仓内截留')}
                      </Button>
                    )}
                    {canOperate && (
                      <Button size="small" type="primary" onClick={() => handleAction(r.id, 'complete')}>
                        {tr('Complete', '完成拦截')}
                      </Button>
                    )}
                    {canCancel && (
                      <Button size="small" danger onClick={() => handleAction(r.id, 'cancel')}>
                        {tr('Cancel', '取消')}
                      </Button>
                    )}
                  </Space>
                );
              },
            },
          ]}
        />
      </V4Card>

      <Modal
        open={createOpen}
        title={tr('New Order Intercept', '发起订单拦截')}
        onCancel={() => setCreateOpen(false)}
        onOk={handleCreate}
        confirmLoading={saving}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="orderNo" label={tr('Order No', '出库单号（与跟踪号二选一）')}>
            <Input placeholder="OUT-261211-0001" />
          </Form.Item>
          <Form.Item name="trackingNo" label={tr('Tracking No', '跟踪号')}>
            <Input placeholder="TRK-..." />
          </Form.Item>
          <Form.Item name="interceptType" label={tr('Intercept Type', '拦截类型')} rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'WAREHOUSE_ONLY', label: tr('Warehouse Hold', '仓内拦截') },
                { value: 'CARRIER_INTERCEPT', label: tr('Carrier Intercept', '物流拦截') },
              ]}
            />
          </Form.Item>
          <Form.Item name="reason" label={tr('Reason', '拦截原因')} rules={[{ required: true, message: tr('Reason is required', '请填写拦截原因') }]}>
            <Input.TextArea rows={3} placeholder={tr('e.g. Customer cancelled or wrong address', '如：客户取消订单或地址错误')} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={Boolean(notifyTarget)}
        title={tr('Notify Carrier Intercept', '下发物流拦截指令')}
        onCancel={() => setNotifyTarget(null)}
        onOk={handleNotifyLogistics}
        confirmLoading={saving}
      >
        <Form form={notifyForm} layout="vertical">
          <Form.Item name="logisticsRef" label={tr('Carrier Reference / Case ID', '承运商拦截回执号（可选）')}>
            <Input placeholder="CASE-998811" />
          </Form.Item>
          <Form.Item name="remark" label={tr('Remark', '备注')}>
            <Input.TextArea rows={2} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default OrderIntercepts;
