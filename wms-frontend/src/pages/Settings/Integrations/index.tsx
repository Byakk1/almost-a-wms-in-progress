import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Form, Input, Modal } from 'antd';
import {
  ApiOutlined,
  SafetyCertificateOutlined,
  SendOutlined,
} from '@ant-design/icons';
import request from '../../../utils/request';
import { message, modal } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  IconAlert,
  IconOutbound,
  IconPlus,
  IconRefresh,
  IconTransit,
  IconWarehouse,
  V4Card,
  V4DataTable,
  V4KpiCard,
  V4PageHeader,
  V4Segmented,
  V4StatusPill,
  type V4Column,
  type V4RowActionItem,
  type V4Tone,
} from '../../../components/v4';

type TabKey = 'webhooks' | 'outbox' | 'wcs';

const IntegrationsPage: React.FC = () => {
  const { tr } = useI18n();
  const [activeTab, setActiveTab] = useState<TabKey>('webhooks');
  const [webhooks, setWebhooks] = useState<any[]>([]);
  const [outbox, setOutbox] = useState<any[]>([]);
  const [wcsTasks, setWcsTasks] = useState<any[]>([]);
  const [reconcile, setReconcile] = useState<any>(null);
  const [chainResult, setChainResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [wh, ob, wcs, rec]: any[] = await Promise.all([
        request.get('/integrations/webhooks'),
        request.get('/integrations/outbox', { params: { pageSize: 50 } }),
        request.get('/wcs/tasks', { params: { pageSize: 50 } }),
        request.get('/integrations/reconcile'),
      ]);
      setWebhooks(wh?.data ?? []);
      setOutbox(ob?.data ?? []);
      setWcsTasks(wcs?.data ?? []);
      setReconcile(rec?.data ?? null);
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreateWebhook = async () => {
    const vals = await form.validateFields();
    const res: any = await request.post('/integrations/webhooks', vals);
    message.success(
      tr(
        `Webhook created (signing secret: ${res?.data?.secret ?? ''} — save securely)`,
        `Webhook 已创建（签名密钥：${res?.data?.secret ?? ''}，请妥善保存）`,
      ),
    );
    setModalOpen(false);
    form.resetFields();
    await loadAll();
  };

  const handleDeleteWebhook = (r: any) => {
    modal.confirm({
      title: tr(`Delete webhook "${r.name}"?`, `确认删除 Webhook「${r.name}」？`),
      okText: tr('Delete', '删除'),
      cancelText: tr('Cancel', '取消'),
      okButtonProps: { danger: true },
      onOk: async () => {
        await request.delete(`/integrations/webhooks/${r.id}`);
        message.success(tr('Webhook deleted', '已删除 Webhook'));
        await loadAll();
      },
    });
  };

  const handleDispatch = async () => {
    const res: any = await request.post('/integrations/outbox/dispatch', { limit: 25 });
    const d = res?.data;
    message.success(
      tr(
        `Outbox dispatched: ${d?.delivered ?? 0} delivered, ${d?.failed ?? 0} retried, ${d?.deadLettered ?? 0} dead-lettered`,
        `Outbox 投递完成：成功 ${d?.delivered ?? 0}，重试 ${d?.failed ?? 0}，死信 ${d?.deadLettered ?? 0}`,
      ),
    );
    await loadAll();
  };

  const handleRetryOutbox = async (id: string) => {
    await request.post(`/integrations/outbox/${id}/retry`);
    message.success(tr('Re-queued for delivery', '已重新入队'));
    await loadAll();
  };

  const handleSweepWcs = async () => {
    const res: any = await request.post('/wcs/sweep-timeouts', { autoCompensate: true });
    message.success(
      tr(
        `WCS timeout sweep complete: ${res?.data?.timedOutCount ?? 0} timed out, ${res?.data?.compensatedCount ?? 0} auto-compensated`,
        `WCS 超时巡检完成：超时 ${res?.data?.timedOutCount ?? 0}，已自动补偿 ${res?.data?.compensatedCount ?? 0}`,
      ),
    );
    await loadAll();
  };

  const handleVerifyChain = async () => {
    const res: any = await request.get('/audit/verify-chain');
    setChainResult(res?.data ?? null);
    if (res?.data?.valid) {
      message.success(tr('Audit log SHA-256 hash chain verified', '审计日志 SHA-256 哈希链校验通过'));
    } else {
      message.error(tr('Audit log hash chain anomaly detected!', '检测到审计日志哈希链异常！'));
    }
  };

  const outboxTone = (status: string): V4Tone => {
    if (status === 'DELIVERED') return 'green';
    if (status === 'DEAD_LETTER') return 'red';
    return 'amber';
  };

  const webhookColumns: V4Column<any>[] = [
    { key: 'name', title: tr('Name', '名称'), dataIndex: 'name', width: 165 },
    {
      key: 'url',
      title: tr('Target URL', '目标 URL'),
      render: (r) => <span className="v4-mono text-[12px] break-all">{r.url}</span>,
    },
    { key: 'events', title: tr('Events', '事件'), dataIndex: 'events', width: 170, mono: true },
    { key: 'secret', title: tr('Secret Prefix', '密钥前缀'), dataIndex: 'secret', width: 140, mono: true },
  ];

  const outboxColumns: V4Column<any>[] = [
    { key: 'eventType', title: tr('Event Type', '事件类型'), dataIndex: 'eventType', width: 180, mono: true },
    {
      key: 'entity',
      title: tr('Entity', '实体'),
      width: 220,
      mono: true,
      render: (r) => `${r.entityType} / ${r.entityId}`,
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      width: 135,
      render: (r) => <V4StatusPill label={r.status} tone={outboxTone(r.status)} />,
    },
    {
      key: 'attempts',
      title: tr('Attempts', '尝试次数'),
      width: 95,
      mono: true,
      render: (r) => `${r.attempts}/${r.maxAttempts}`,
    },
    {
      key: 'lastError',
      title: tr('Last Error', '最近错误'),
      render: (r) => <span className="text-[12px] text-v4-muted">{r.lastError || '—'}</span>,
    },
  ];

  const wcsColumns: V4Column<any>[] = [
    { key: 'taskNo', title: tr('Task No.', '设备任务号'), dataIndex: 'taskNo', width: 165, mono: true },
    {
      key: 'equipment',
      title: tr('Equipment / Type', '设备 / 类型'),
      width: 165,
      render: (r) => `${r.equipmentType} · ${r.taskType}`,
    },
    {
      key: 'path',
      title: tr('Path', '路径'),
      width: 190,
      mono: true,
      render: (r) => `${r.fromLocationCode ?? '—'} → ${r.toLocationCode ?? '—'}`,
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      width: 130,
      render: (r) => (
        <V4StatusPill
          label={r.status}
          tone={
            r.status === 'COMPLETED'
              ? 'green'
              : r.status === 'FAILED' || r.status === 'TIMED_OUT'
                ? 'red'
                : 'primary'
          }
        />
      ),
    },
    {
      key: 'note',
      title: tr('Compensation / Error', '补偿/错误备注'),
      render: (r) => r.compensationNote || r.lastError || '—',
    },
  ];

  const outboxActions = (r: any): V4RowActionItem[] => {
    if (r.status === 'DEAD_LETTER' || r.status === 'FAILED') {
      return [
        {
          key: 'retry',
          label: tr('Retry Delivery', '重试'),
          onClick: () => void handleRetryOutbox(r.id),
        },
      ];
    }
    return [];
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Integrations · WCS · Audit Integrity', '集成中台 · WCS 设备 · 审计校验')}
        subtitle={tr(
          'Webhook & outbox delivery, daily operational reconciliation, WCS/AGV task scheduling, and SHA-256 audit hash verification',
          'Webhook / Outbox 异步事件投递、每日对账、WCS/AGV 设备任务调度与审计哈希链核验',
        )}
        extra={
          <>
            <button type="button" onClick={handleVerifyChain} className="v4-btn-ghost">
              <SafetyCertificateOutlined />
              <span>{tr('Verify Audit Chain', '校验审计哈希链')}</span>
            </button>
            <button type="button" onClick={() => void loadAll()} className="v4-btn-primary">
              <IconRefresh className={loading ? 'animate-spin' : ''} />
              <span>{tr('Refresh', '刷新')}</span>
            </button>
          </>
        }
      />

      {chainResult && (
        <Alert
          type={chainResult.valid ? 'success' : 'error'}
          showIcon
          message={tr(
            `Audit Hash Chain: ${chainResult.valid ? 'Intact & Verified' : 'Anomaly Detected'} (${chainResult.checkedHashedRows} hashed rows checked, ${chainResult.legacyUnhashedRows} legacy unhashed, ${chainResult.brokenCount} broken, ${chainResult.missingLinkCount} missing links)`,
            `审计哈希链校验：${chainResult.valid ? '完整无篡改' : '异常'}（已校验 ${chainResult.checkedHashedRows} 行，历史未加链 ${chainResult.legacyUnhashedRows} 行，损坏 ${chainResult.brokenCount}，断链 ${chainResult.missingLinkCount}）`,
          )}
        />
      )}

      {reconcile && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <V4KpiCard
            icon={<IconOutbound size={22} />}
            tone="primary"
            label={tr(`Orders Created (${reconcile.date})`, `新建出库单 (${reconcile.date})`)}
            value={reconcile.ordersCreated ?? 0}
          />
          <V4KpiCard
            icon={<IconTransit size={22} />}
            tone="green"
            label={tr('Orders Shipped', '已发运单')}
            value={reconcile.ordersShipped ?? 0}
          />
          <V4KpiCard
            icon={<IconWarehouse size={22} />}
            tone="chart2"
            label={tr('Inventory Transactions', '库存流水笔数')}
            value={reconcile.inventoryTransactions?.count ?? 0}
          />
          <V4KpiCard
            icon={<IconAlert size={22} />}
            tone={reconcile.outbox?.deadLetter ? 'red' : 'green'}
            label={tr('Outbox Delivered / Dead-Letter', 'Outbox 已投递 / 死信')}
            value={`${reconcile.outbox?.delivered ?? 0} / ${reconcile.outbox?.deadLetter ?? 0}`}
          />
        </div>
      )}

      <V4Card
        title={
          <V4Segmented<TabKey>
            value={activeTab}
            onChange={setActiveTab}
            options={[
              { value: 'webhooks', label: tr('Webhooks', 'Webhook 订阅'), count: webhooks.length },
              { value: 'outbox', label: tr('Outbox / DLQ', 'Outbox / 死信队列'), count: outbox.length },
              { value: 'wcs', label: tr('WCS / AGV Tasks', 'WCS / AGV 设备任务'), count: wcsTasks.length },
            ]}
          />
        }
        extra={
          activeTab === 'webhooks' ? (
            <button type="button" onClick={() => setModalOpen(true)} className="v4-btn-primary h-9 px-4 text-[12.5px]">
              <IconPlus />
              <span>{tr('New Webhook', '新建 Webhook')}</span>
            </button>
          ) : activeTab === 'outbox' ? (
            <button type="button" onClick={handleDispatch} className="v4-btn-primary h-9 px-4 text-[12.5px]">
              <SendOutlined />
              <span>{tr('Dispatch Batch Now', '立即触发一次投递')}</span>
            </button>
          ) : (
            <button type="button" onClick={handleSweepWcs} className="v4-btn-ghost h-9 px-4 text-[12.5px]">
              <ApiOutlined />
              <span>{tr('Sweep Timeouts & Compensate', '超时巡检并自动补偿')}</span>
            </button>
          )
        }
      >
        {activeTab === 'webhooks' && (
          <V4DataTable<any>
            rowKey="id"
            loading={loading}
            dataSource={webhooks}
            columns={webhookColumns}
            pagination={false}
            rowActions={(r) => [
              {
                key: 'del',
                label: tr('Delete', '删除'),
                danger: true,
                onClick: () => handleDeleteWebhook(r),
              },
            ]}
          />
        )}

        {activeTab === 'outbox' && (
          <V4DataTable<any>
            rowKey="id"
            loading={loading}
            dataSource={outbox}
            columns={outboxColumns}
            pagination={false}
            rowActions={outboxActions}
          />
        )}

        {activeTab === 'wcs' && (
          <V4DataTable<any>
            rowKey="id"
            loading={loading}
            dataSource={wcsTasks}
            columns={wcsColumns}
            pagination={false}
          />
        )}
      </V4Card>

      <Modal
        title={tr('New Webhook Subscription', '新建 Webhook 订阅')}
        open={modalOpen}
        onOk={handleCreateWebhook}
        onCancel={() => setModalOpen(false)}
        okText={tr('Create', '创建')}
        cancelText={tr('Cancel', '取消')}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" initialValues={{ events: '*' }}>
          <Form.Item
            name="name"
            label={tr('Subscription Name', '订阅名称')}
            rules={[{ required: true }]}
          >
            <Input placeholder={tr('e.g. ERP Order Sync', '如 ERP 订单同步')} />
          </Form.Item>
          <Form.Item
            name="url"
            label={tr('Callback URL', '回调 URL')}
            rules={[{ required: true }]}
          >
            <Input placeholder="https://erp.example.com/webhooks/wms" />
          </Form.Item>
          <Form.Item
            name="events"
            label={tr('Subscribed Events (comma-separated or *)', '订阅事件（逗号分隔或 *）')}
          >
            <Input />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default IntegrationsPage;
