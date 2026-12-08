import React, { useEffect, useState } from 'react';
import { PageContainer } from '@ant-design/pro-components';
import { Alert, Button, Card, Descriptions, Form, Input, Modal, Space, Table, Tabs, Tag } from 'antd';
import { ApiOutlined, PlusOutlined, SafetyCertificateOutlined, SendOutlined, SyncOutlined } from '@ant-design/icons';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';

const IntegrationsPage: React.FC = () => {
  const [webhooks, setWebhooks] = useState<any[]>([]);
  const [outbox, setOutbox] = useState<any[]>([]);
  const [wcsTasks, setWcsTasks] = useState<any[]>([]);
  const [reconcile, setReconcile] = useState<any>(null);
  const [chainResult, setChainResult] = useState<any>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm();

  const loadAll = async () => {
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
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const handleCreateWebhook = async () => {
    const vals = await form.validateFields();
    const res: any = await request.post('/integrations/webhooks', vals);
    message.success(`Webhook 已创建（签名密钥：${res?.data?.secret ?? ''}，请妥善保存）`);
    setModalOpen(false);
    form.resetFields();
    await loadAll();
  };

  const handleDispatch = async () => {
    const res: any = await request.post('/integrations/outbox/dispatch', { limit: 25 });
    const d = res?.data;
    message.success(`Outbox 投递完成：成功 ${d?.delivered ?? 0}，重试 ${d?.failed ?? 0}，死信 ${d?.deadLettered ?? 0}`);
    await loadAll();
  };

  const handleSweepWcs = async () => {
    const res: any = await request.post('/wcs/sweep-timeouts', { autoCompensate: true });
    message.success(`WCS 超时巡检完成：超时 ${res?.data?.timedOutCount ?? 0}，已自动补偿 ${res?.data?.compensatedCount ?? 0}`);
    await loadAll();
  };

  const handleVerifyChain = async () => {
    const res: any = await request.get('/audit/verify-chain');
    setChainResult(res?.data ?? null);
    if (res?.data?.valid) message.success('审计日志 SHA-256 哈希链校验通过');
    else message.error('检测到审计日志哈希链异常！');
  };

  return (
    <PageContainer
      header={{
        title: '集成中台 · WCS 设备 · 审计校验',
        subTitle: 'Webhook / Outbox 异步事件投递、每日对账、WCS/AGV 设备任务调度与审计哈希链核验',
        extra: [
          <Button key="chain" icon={<SafetyCertificateOutlined />} onClick={handleVerifyChain}>校验审计哈希链</Button>,
          <Button key="refresh" icon={<SyncOutlined />} onClick={loadAll}>刷新</Button>,
        ],
      }}
    >
      {chainResult && (
        <Alert
          className="mb-4"
          type={chainResult.valid ? 'success' : 'error'}
          showIcon
          message={`审计哈希链校验：${chainResult.valid ? '完整无篡改' : '异常'}（已校验 ${chainResult.checkedHashedRows} 行，历史未加链 ${chainResult.legacyUnhashedRows} 行，损坏 ${chainResult.brokenCount}，断链 ${chainResult.missingLinkCount}）`}
        />
      )}

      {reconcile && (
        <Card size="small" className="mb-4" title={`今日集成与作业对账 (${reconcile.date})`}>
          <Descriptions size="small" column={4}>
            <Descriptions.Item label="新建出库单">{reconcile.ordersCreated}</Descriptions.Item>
            <Descriptions.Item label="已发运单">{reconcile.ordersShipped}</Descriptions.Item>
            <Descriptions.Item label="库存流水笔数">{reconcile.inventoryTransactions?.count ?? 0}</Descriptions.Item>
            <Descriptions.Item label="Outbox 已投递 / 死信">
              {reconcile.outbox?.delivered ?? 0} / <Tag color={reconcile.outbox?.deadLetter ? 'red' : 'green'}>{reconcile.outbox?.deadLetter ?? 0}</Tag>
            </Descriptions.Item>
          </Descriptions>
        </Card>
      )}

      <Card>
        <Tabs
          items={[
            {
              key: 'webhooks',
              label: `Webhook 订阅 (${webhooks.length})`,
              children: (
                <>
                  <div className="mb-3">
                    <Button type="primary" icon={<PlusOutlined />} onClick={() => setModalOpen(true)}>新建 Webhook</Button>
                  </div>
                  <Table
                    rowKey="id"
                    size="small"
                    dataSource={webhooks}
                    columns={[
                      { title: '名称', dataIndex: 'name', width: 150 },
                      { title: '目标 URL', dataIndex: 'url', ellipsis: true },
                      { title: '事件', dataIndex: 'events', width: 160 },
                      { title: '密钥前缀', dataIndex: 'secret', width: 130 },
                      {
                        title: '操作',
                        width: 90,
                        render: (_, r) => (
                          <a
                            className="text-wms-exception"
                            onClick={async () => {
                              await request.delete(`/integrations/webhooks/${r.id}`);
                              await loadAll();
                            }}
                          >
                            删除
                          </a>
                        ),
                      },
                    ]}
                  />
                </>
              ),
            },
            {
              key: 'outbox',
              label: `Outbox / 死信队列 (${outbox.length})`,
              children: (
                <>
                  <div className="mb-3">
                    <Button type="primary" icon={<SendOutlined />} onClick={handleDispatch}>立即触发一次投递</Button>
                  </div>
                  <Table
                    rowKey="id"
                    size="small"
                    dataSource={outbox}
                    columns={[
                      { title: '事件类型', dataIndex: 'eventType', width: 170 },
                      { title: '实体', render: (_, r) => `${r.entityType} / ${r.entityId}`, width: 210 },
                      { title: '状态', dataIndex: 'status', width: 120, render: (v) => <Tag color={v === 'DELIVERED' ? 'green' : v === 'DEAD_LETTER' ? 'red' : 'orange'}>{v}</Tag> },
                      { title: '尝试次数', render: (_, r) => `${r.attempts}/${r.maxAttempts}`, width: 90 },
                      { title: '最近错误', dataIndex: 'lastError', ellipsis: true },
                      {
                        title: '操作',
                        width: 90,
                        render: (_, r) =>
                          (r.status === 'DEAD_LETTER' || r.status === 'FAILED') && (
                            <a
                              onClick={async () => {
                                await request.post(`/integrations/outbox/${r.id}/retry`);
                                message.success('已重新入队');
                                await loadAll();
                              }}
                            >
                              重试
                            </a>
                          ),
                      },
                    ]}
                  />
                </>
              ),
            },
            {
              key: 'wcs',
              label: `WCS / AGV 设备任务 (${wcsTasks.length})`,
              children: (
                <>
                  <Space className="mb-3">
                    <Button icon={<ApiOutlined />} onClick={handleSweepWcs}>超时巡检并自动补偿</Button>
                  </Space>
                  <Table
                    rowKey="id"
                    size="small"
                    dataSource={wcsTasks}
                    columns={[
                      { title: '设备任务号', dataIndex: 'taskNo', width: 155 },
                      { title: '设备 / 类型', render: (_, r) => `${r.equipmentType} · ${r.taskType}`, width: 150 },
                      { title: '路径', render: (_, r) => `${r.fromLocationCode ?? '—'} → ${r.toLocationCode ?? '—'}`, width: 180 },
                      { title: '状态', dataIndex: 'status', width: 120, render: (v) => <Tag>{v}</Tag> },
                      { title: '补偿/错误备注', render: (_, r) => r.compensationNote || r.lastError || '—', ellipsis: true },
                    ]}
                  />
                </>
              ),
            },
          ]}
        />
      </Card>

      <Modal title="新建 Webhook 订阅" open={modalOpen} onOk={handleCreateWebhook} onCancel={() => setModalOpen(false)}>
        <Form form={form} layout="vertical" initialValues={{ events: '*' }}>
          <Form.Item name="name" label="订阅名称" rules={[{ required: true }]}><Input placeholder="如 ERP 订单同步" /></Form.Item>
          <Form.Item name="url" label="回调 URL" rules={[{ required: true }]}><Input placeholder="https://erp.example.com/webhooks/wms" /></Form.Item>
          <Form.Item name="events" label="订阅事件（逗号分隔或 *）"><Input /></Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
};

export default IntegrationsPage;
