import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Form, Input, InputNumber, Modal, Select, Switch } from 'antd';
import {
  ApiOutlined,
  SafetyCertificateOutlined,
  SendOutlined,
} from '@ant-design/icons';
import request from '../../../utils/request';
import { message, modal } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { formatCustomerLabel, getCustomerCode } from '../../../utils/customerLabel';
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

type TabKey = 'webhooks' | 'outbox' | 'deliveries' | 'inboundDlq' | 'jobs' | 'erpApps' | 'skuMappings' | 'wcs';

const IntegrationsPage: React.FC = () => {
  const { tr } = useI18n();
  const [activeTab, setActiveTab] = useState<TabKey>('webhooks');
  const [webhooks, setWebhooks] = useState<any[]>([]);
  const [outbox, setOutbox] = useState<any[]>([]);
  const [deliveries, setDeliveries] = useState<any[]>([]);
  const [inboundLogs, setInboundLogs] = useState<any[]>([]);
  const [jobsHealth, setJobsHealth] = useState<{ jobs: any[]; recentRuns: any[]; deliveryQueue?: any }>({ jobs: [], recentRuns: [] });
  const [erpApps, setErpApps] = useState<any[]>([]);
  const [sdkCatalog, setSdkCatalog] = useState<{ sdkVersion?: string; channels?: any[]; carriers?: any[] } | null>(null);
  const [skuMappings, setSkuMappings] = useState<any[]>([]);
  const [wcsTasks, setWcsTasks] = useState<any[]>([]);
  const [customers, setCustomers] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [products, setProducts] = useState<Array<{ id: string; sku: string; name: string; customerId: string }>>([]);
  const [reconcile, setReconcile] = useState<any>(null);
  const [chainResult, setChainResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [appModalOpen, setAppModalOpen] = useState(false);
  const [mappingModalOpen, setMappingModalOpen] = useState(false);
  const [form] = Form.useForm();
  const [appForm] = Form.useForm();
  const [mappingForm] = Form.useForm();
  const mappingCustomerId = Form.useWatch('customerId', mappingForm);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [wh, ob, deliv, inboundRes, jobsRes, apps, sdkCat, maps, wcs, rec, cust, whList, prodList]: any[] = await Promise.all([
        request.get('/integrations/webhooks'),
        request.get('/integrations/outbox', { params: { pageSize: 50 } }),
        request.get('/integrations/deliveries', { params: { pageSize: 50 } }).catch(() => ({ data: [] })),
        request.get('/erp-connectors/inbound-webhooks', { params: { pageSize: 50 } }).catch(() => ({ data: [] })),
        request.get('/integrations/jobs').catch(() => ({ data: { jobs: [], recentRuns: [] } })),
        request.get('/erp-connectors/apps').catch(() => ({ data: [] })),
        request.get('/erp-connectors/sdk/catalog').catch(() => ({ data: null })),
        request.get('/erp-connectors/sku-mappings').catch(() => ({ data: [] })),
        request.get('/wcs/tasks', { params: { pageSize: 50 } }),
        request.get('/integrations/reconcile'),
        request.get('/customers', { params: { pageSize: 200 } }).catch(() => ({ data: [] })),
        request.get('/warehouses').catch(() => ({ data: [] })),
        request.get('/products', { params: { pageSize: 500 } }).catch(() => ({ data: [] })),
      ]);
      setWebhooks(wh?.data ?? []);
      setOutbox(ob?.data ?? []);
      setDeliveries(Array.isArray(deliv?.data) ? deliv.data : []);
      setInboundLogs(Array.isArray(inboundRes?.data) ? inboundRes.data : []);
      setJobsHealth(jobsRes?.data ?? { jobs: [], recentRuns: [] });
      setErpApps(Array.isArray(apps?.data) ? apps.data : []);
      setSdkCatalog(sdkCat?.data ?? null);
      setSkuMappings(Array.isArray(maps?.data) ? maps.data : []);
      setWcsTasks(wcs?.data ?? []);
      setReconcile(rec?.data ?? null);
      setCustomers(Array.isArray(cust?.data) ? cust.data : []);
      setWarehouses(Array.isArray(whList?.data) ? whList.data : []);
      setProducts(Array.isArray(prodList?.data) ? prodList.data : []);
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

  const handleRetryDelivery = async (id: string) => {
    await request.post(`/integrations/deliveries/${id}/retry`);
    message.success(tr('Delivery re-queued', '投递任务已重新入队'));
    await loadAll();
  };

  const handleReplayInboundLog = async (id: string) => {
    await request.post(`/erp-connectors/inbound-webhooks/${id}/replay`);
    message.success(tr('Inbound webhook replayed successfully', '入站回调重放成功'));
    await loadAll();
  };

  const handleRunJobNow = async (job: string) => {
    const res: any = await request.post(`/integrations/jobs/${job}/run`, {});
    const d = res?.data;
    if (d?.acquired === false) {
      message.warning(tr(`Job "${job}" is currently locked by another worker`, `任务 ${job} 正在被其他实例执行`));
    } else if (d?.error) {
      message.error(tr(`Job "${job}" failed: ${d.error}`, `任务 ${job} 执行失败：${d.error}`));
    } else {
      message.success(tr(`Job "${job}" completed`, `调度任务 ${job} 已执行完成`));
    }
    await loadAll();
  };

  const handlePushShopifyInventory = async (app: any, fullSync = false) => {
    const res: any = await request.post(`/erp-connectors/apps/${app.id}/push-inventory`, { fullSync });
    const d = res?.data;
    message.success(
      d?.skipped
        ? tr(`Skipped (${d.reason})`, `已跳过库存回推（${d.reason}）`)
        : tr(
            `Pushed ${d?.pushed ?? 0} SKU(s), skipped ${d?.skippedUnmapped ?? 0}, failed ${d?.failed ?? 0}`,
            `Shopify 库存回推完成：成功 ${d?.pushed ?? 0}，未映射跳过 ${d?.skippedUnmapped ?? 0}，失败 ${d?.failed ?? 0}`,
          ),
    );
    await loadAll();
  };

  const handleCreateErpApp = async () => {
    const vals = await appForm.validateFields();
    await request.post('/erp-connectors/apps', vals);
    message.success(tr('ERP / Store connector created', '外部店铺/ERP 连接器已创建'));
    setAppModalOpen(false);
    appForm.resetFields();
    await loadAll();
  };

  const handleTestErpApp = async (app: any) => {
    const res: any = await request.post(`/erp-connectors/apps/${app.id}/test-connection`);
    const d = res?.data;
    if (d?.ok) {
      message.success(
        tr(
          `[${d.mode}] ${d.message} (${d.latencyMs ?? 0}ms)`,
          `[${d.mode}] 连接校验通过：${d.message}（${d.latencyMs ?? 0}ms）`,
        ),
      );
    } else {
      message.error(tr('Connector check failed', '连接校验失败'));
    }
  };

  const handlePullShopifyOrders = async (app: any) => {
    const res: any = await request.post(`/erp-connectors/apps/${app.id}/pull-orders`);
    const d = res?.data;
    if (d?.channelId) {
      const fbaCount = Array.isArray(d.fbaInboundPlans) ? d.fbaInboundPlans.length : 0;
      const previewNoteEn = d.previewOnly ? ' (preview only — cursor unchanged)' : '';
      const previewNoteZh = d.previewOnly ? '（预览拉取，游标未推进）' : '';
      message.success(
        tr(
          `SDK (${d.channelId}) fetched ${d.pulledCount ?? 0} order(s)${fbaCount > 0 ? ` + ${fbaCount} FBA inbound plan(s)` : ''}${previewNoteEn}`,
          `SDK（${d.channelId}）拉取 ${d.pulledCount ?? 0} 单${fbaCount > 0 ? `，FBA 头程计划 ${fbaCount} 份` : ''}${previewNoteZh}`,
        ),
      );
    } else {
      message.success(
        tr(
          `Pulled ${d?.pulledCount ?? 0}: ${d?.createdCount ?? 0} created, ${d?.duplicateCount ?? 0} duplicates, ${d?.failedCount ?? 0} failed`,
          `Shopify 拉单完成：共 ${d?.pulledCount ?? 0} 单，新建 ${d?.createdCount ?? 0}，去重 ${d?.duplicateCount ?? 0}，失败 ${d?.failedCount ?? 0}`,
        ),
      );
    }
    await loadAll();
  };

  const handleDeleteErpApp = (r: any) => {
    modal.confirm({
      title: tr(`Delete connector "${r.shopDomainOrAppId}"?`, `确认删除连接器「${r.shopDomainOrAppId}」？`),
      okButtonProps: { danger: true },
      onOk: async () => {
        await request.delete(`/erp-connectors/apps/${r.id}`);
        message.success(tr('Connector deleted', '连接器已删除'));
        await loadAll();
      },
    });
  };

  const handleCreateMapping = async () => {
    const vals = await mappingForm.validateFields();
    await request.post('/erp-connectors/sku-mappings', vals);
    message.success(tr('SKU / Bundle mapping created', 'SKU / 组合装映射已创建'));
    setMappingModalOpen(false);
    mappingForm.resetFields();
    await loadAll();
  };

  const handleDeleteMapping = (r: any) => {
    modal.confirm({
      title: tr(`Delete mapping "${r.externalSkuCode}"?`, `确认删除映射「${r.externalSkuCode}」？`),
      okButtonProps: { danger: true },
      onOk: async () => {
        await request.delete(`/erp-connectors/sku-mappings/${r.id}`);
        message.success(tr('Mapping deleted', '映射已删除'));
        await loadAll();
      },
    });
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
      key: 'tenant',
      title: tr('Tenant Scope', '租户隔离'),
      width: 155,
      render: (r) =>
        r.customerCode ? (
          <V4StatusPill label={`${r.customerCode} · ${r.customerName ?? ''}`} tone="primary" showDot={false} />
        ) : (
          <V4StatusPill label={tr('Warehouse Global', '仓主全局')} tone="neutral" showDot={false} />
        ),
    },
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
      key: 'customerId',
      title: tr('Tenant', '归属货主'),
      width: 140,
      mono: true,
      render: (r) => {
        if (!r.customerId) return <span className="text-v4-muted">—</span>;
        const c = customers.find((x) => x.id === r.customerId);
        return c ? getCustomerCode(c) || c.name : r.customerId.slice(0, 10);
      },
    },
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

  const erpAppColumns: V4Column<any>[] = [
    { key: 'platform', title: tr('Platform', '平台'), width: 125, render: (r) => <V4StatusPill label={r.platform} tone="primary" showDot={false} /> },
    { key: 'shop', title: tr('Shop Domain / App ID', '店铺域名 / 应用标识'), dataIndex: 'shopDomainOrAppId', mono: true },
    { key: 'customer', title: tr('Customer', '归属货主'), width: 150, render: (r) => `${r.customerCode ?? ''} ${r.customerName ?? ''}` },
    { key: 'warehouse', title: tr('Default WH', '默认发货仓'), width: 120, mono: true, render: (r) => r.warehouseCode || '—' },
    { key: 'token', title: tr('Token / Hook', '凭据 / 验签'), width: 170, mono: true, render: (r) => `${r.credentialHint || '—'} / ${r.webhookSecretHint || '—'}` },
    {
      key: 'status',
      title: tr('Status', '状态'),
      width: 115,
      render: (r) => <V4StatusPill label={r.status} tone={r.status === 'ACTIVE' ? 'green' : r.status === 'AUTH_EXPIRED' ? 'red' : 'amber'} />,
    },
    { key: 'lastSync', title: tr('Last Sync / Error', '最近同步 / 异常'), render: (r) => r.lastError || (r.lastOrderSyncAt ? String(r.lastOrderSyncAt).slice(0, 19).replace('T', ' ') : '—') },
  ];

  const skuMappingColumns: V4Column<any>[] = [
    { key: 'customer', title: tr('Customer', '归属货主'), width: 150, render: (r) => `${r.customerCode ?? ''} ${r.customerName ?? ''}` },
    { key: 'platform', title: tr('Platform', '平台'), width: 115, render: (r) => <V4StatusPill label={r.platform} tone="neutral" showDot={false} /> },
    { key: 'ext', title: tr('External / Bundle SKU', '店铺 MSKU / 组合装编码'), dataIndex: 'externalSkuCode', mono: true },
    { key: 'phys', title: tr('Physical Warehouse SKU', '仓内物理 SKU'), render: (r) => <span><code className="v4-mono font-semibold">{r.productSku}</code> · {r.productName ?? ''}</span> },
    { key: 'mult', title: tr('Bundle Multiplier', '拆单倍数'), width: 110, mono: true, render: (r) => <V4StatusPill label={`× ${r.bundleMultiplier}`} tone={r.bundleMultiplier > 1 ? 'amber' : 'green'} showDot={false} /> },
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
              { value: 'outbox', label: tr('Outbox', 'Outbox 事件'), count: outbox.length },
              { value: 'deliveries', label: tr('Deliveries / DLQ', '投递队列 / 死信'), count: deliveries.length },
              { value: 'inboundDlq', label: tr('Inbound DLQ', '入站回调死信'), count: inboundLogs.length },
              { value: 'jobs', label: tr('Scheduled Jobs', '定时任务调度'), count: jobsHealth.jobs.length },
              { value: 'erpApps', label: tr('ERP & Shopify Apps', 'ERP / 店铺连接器'), count: erpApps.length },
              { value: 'skuMappings', label: tr('SKU & Bundle Map', 'SKU / 组合装映射'), count: skuMappings.length },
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
          ) : activeTab === 'erpApps' ? (
            <button
              type="button"
              onClick={() => {
                appForm.resetFields();
                appForm.setFieldsValue({ platform: 'SHOPIFY', syncOrdersEnabled: true, syncStockEnabled: true });
                setAppModalOpen(true);
              }}
              className="v4-btn-primary h-9 px-4 text-[12.5px]"
            >
              <IconPlus />
              <span>{tr('New Connector', '新建店铺/ERP 连接')}</span>
            </button>
          ) : activeTab === 'skuMappings' ? (
            <button
              type="button"
              onClick={() => {
                mappingForm.resetFields();
                mappingForm.setFieldsValue({ platform: 'ALL', bundleMultiplier: 1 });
                setMappingModalOpen(true);
              }}
              className="v4-btn-primary h-9 px-4 text-[12.5px]"
            >
              <IconPlus />
              <span>{tr('New SKU Mapping', '新增 SKU/组合装映射')}</span>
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

        {activeTab === 'deliveries' && (
          <V4DataTable<any>
            rowKey="id"
            loading={loading}
            dataSource={deliveries}
            pagination={false}
            columns={[
              {
                key: 'sub',
                title: tr('Subscriber', '订阅方'),
                render: (r) => (
                  <div>
                    <div className="font-medium text-v4-heading">{r.subscription?.name || r.subscriptionId}</div>
                    <div className="v4-mono text-[11px] text-v4-muted truncate max-w-[220px]">{r.subscription?.url}</div>
                  </div>
                ),
              },
              {
                key: 'event',
                title: tr('Event', '事件类型'),
                width: 190,
                mono: true,
                render: (r) => <span className="v4-mono text-[12px]">{r.outboxEvent?.eventType || '—'}</span>,
              },
              {
                key: 'status',
                title: tr('Status', '投递状态'),
                width: 120,
                render: (r) => (
                  <V4StatusPill
                    label={r.status}
                    tone={r.status === 'DELIVERED' ? 'green' : r.status === 'DEAD_LETTER' ? 'red' : r.status === 'FAILED' ? 'amber' : 'primary'}
                  />
                ),
              },
              {
                key: 'attempts',
                title: tr('Attempts / HTTP', '重试 / 状态码'),
                width: 120,
                mono: true,
                render: (r) => (
                  <span className="v4-mono text-[12px]">
                    {r.attempts}/{r.maxAttempts} {r.httpStatus ? `· ${r.httpStatus}` : ''}
                  </span>
                ),
              },
              {
                key: 'lastError',
                title: tr('Last Error', '最近错误'),
                render: (r) => <span className="text-[12px] text-v4-red">{r.lastError || '—'}</span>,
              },
            ]}
            rowActions={(r) =>
              r.status === 'FAILED' || r.status === 'DEAD_LETTER'
                ? [
                    {
                      key: 'retry',
                      label: tr('Replay Delivery', '重放投递'),
                      onClick: () => void handleRetryDelivery(r.id),
                    },
                  ]
                : []
            }
          />
        )}

        {activeTab === 'inboundDlq' && (
          <V4DataTable<any>
            rowKey="id"
            loading={loading}
            dataSource={inboundLogs}
            pagination={false}
            columns={[
              { key: 'provider', title: tr('Provider', '来源平台'), dataIndex: 'provider', width: 130, mono: true },
              { key: 'eventType', title: tr('Event', '事件类型'), dataIndex: 'eventType', width: 160, mono: true },
              {
                key: 'externalEventId',
                title: tr('External ID', '外部事件 ID'),
                dataIndex: 'externalEventId',
                width: 170,
                mono: true,
                render: (r) => <span className="v4-mono text-[12px]">{r.externalEventId || '—'}</span>,
              },
              {
                key: 'signatureValid',
                title: tr('Signature', 'HMAC 验签'),
                width: 130,
                render: (r) => (
                  <V4StatusPill
                    label={r.signatureValid === false ? tr('Invalid HMAC', '验签失败') : tr('Verified', '已验签')}
                    tone={r.signatureValid === false ? 'red' : 'green'}
                  />
                ),
              },
              {
                key: 'status',
                title: tr('Status', '状态'),
                width: 120,
                render: (r) => (
                  <V4StatusPill
                    label={r.status}
                    tone={
                      r.status === 'PROCESSED' || r.status === 'REPLAYED'
                        ? 'green'
                        : r.status === 'FAILED'
                          ? 'red'
                          : 'amber'
                    }
                  />
                ),
              },
              { key: 'attempts', title: tr('Attempts', '尝试次数'), dataIndex: 'attempts', width: 90, align: 'right', mono: true },
              {
                key: 'errorMessage',
                title: tr('Error / Detail', '错误信息'),
                render: (r) => (
                  <span className="text-[12px] text-v4-red break-all">{r.errorMessage || '—'}</span>
                ),
              },
            ]}
            rowActions={(r) =>
              r.status === 'FAILED' &&
              r.signatureValid !== false &&
              ['WOOCOMMERCE', 'TIKTOK_SHOP', 'TEMU'].includes(r.provider)
                ? [
                    {
                      key: 'replay',
                      label: tr('Replay Webhook', '重放回调'),
                      onClick: () => void handleReplayInboundLog(r.id),
                    },
                  ]
                : []
            }
          />
        )}

        {activeTab === 'jobs' && (
          <V4DataTable<any>
            rowKey="job"
            loading={loading}
            dataSource={jobsHealth.jobs}
            pagination={false}
            columns={[
              { key: 'job', title: tr('Job Name', '调度任务'), dataIndex: 'job', width: 220, mono: true },
              {
                key: 'lock',
                title: tr('Lease Lock', '租约锁状态'),
                width: 130,
                render: (r) => (
                  <V4StatusPill
                    label={r.isLocked ? tr('Running / Locked', '执行中') : tr('Idle', '空闲')}
                    tone={r.isLocked ? 'amber' : 'green'}
                  />
                ),
              },
              {
                key: 'lastOk',
                title: tr('Last Result', '上次结果'),
                width: 120,
                render: (r) =>
                  r.lastOk === null ? (
                    <span className="text-v4-muted">—</span>
                  ) : (
                    <V4StatusPill label={r.lastOk ? 'OK' : 'ERROR'} tone={r.lastOk ? 'green' : 'red'} />
                  ),
              },
              {
                key: 'lastStartedAt',
                title: tr('Last Run', '上次运行'),
                width: 165,
                mono: true,
                render: (r) => (
                  <span className="v4-mono text-[12px] text-v4-muted">
                    {r.lastStartedAt ? String(r.lastStartedAt).replace('T', ' ').slice(0, 19) : '—'}
                  </span>
                ),
              },
              {
                key: 'lastDetail',
                title: tr('Detail', '执行摘要'),
                render: (r) => (
                  <span className="v4-mono text-[11.5px] text-v4-muted break-all">{r.lastDetail || '—'}</span>
                ),
              },
            ]}
            rowActions={(r) => [
              {
                key: 'run',
                label: tr('Run Now', '立即运行'),
                onClick: () => void handleRunJobNow(r.job),
              },
            ]}
          />
        )}

        {activeTab === 'erpApps' && (
          <div className="space-y-3">
            <Alert
              type="info"
              showIcon
              message={tr(
                'Open ERP Gateway (/api/v1/open/erp/*) supports Dianxiaomi / Lingxing / Mabang custom overseas warehouse templates via X-API-Key: ck_cust_*; Shopify Webhook callback: POST /api/v1/connectors/shopify/webhooks/orders-paid',
                '通用海外仓 ERP 兼容网关：/api/v1/open/erp/{shipping-methods,skus,inventory,orders}（使用货主 ck_cust_* 密钥鉴权）；Shopify 支付回调地址：POST /api/v1/connectors/shopify/webhooks/orders-paid',
              )}
            />
            {Array.isArray(sdkCatalog?.channels) && sdkCatalog.channels.length > 0 && (
              <div className="rounded-xl border border-v4-border bg-v4-elevated p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <span className="text-[12.5px] font-bold text-v4-heading">
                    {tr(
                      `Connector SDK v${sdkCatalog.sdkVersion ?? '0.1.0'} — Registered Channel Adapters`,
                      `Connector SDK v${sdkCatalog.sdkVersion ?? '0.1.0'} — 已注册电商通道插件`,
                    )}
                  </span>
                  <span className="text-[11.5px] text-v4-muted">
                    {tr('Use credential "sandbox:demo" for offline simulation', '凭据填写 sandbox:demo 可开启离线沙箱联调')}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                  {sdkCatalog.channels.map((ch: any) => (
                    <div key={ch.id} className="rounded-lg border border-v4-border bg-v4-surface p-2.5 text-[12px]">
                      <div className="flex items-center justify-between gap-1 font-semibold text-v4-heading">
                        <span>{tr(ch.name, ch.nameZh || ch.name)}</span>
                        <V4StatusPill label={ch.region} tone="neutral" showDot={false} />
                      </div>
                      {ch.capabilityMatrix && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          <V4StatusPill
                            label={ch.capabilityMatrix.authType}
                            tone="primary"
                            showDot={false}
                          />
                          <V4StatusPill
                            label={
                              ch.capabilityMatrix.liveCredentialVerified
                                ? tr('Live Certified', '实盘已认证')
                                : tr('Protocol Ready · Sandbox', '协议就绪 · 沙箱')
                            }
                            tone={ch.capabilityMatrix.liveCredentialVerified ? 'green' : 'amber'}
                            showDot={false}
                          />
                        </div>
                      )}
                      <div className="mt-1 text-[11px] v4-mono text-v4-muted">
                        {(ch.capabilities ?? []).join(' · ')}
                      </div>
                    </div>
                  ))}
                </div>
                {Array.isArray(sdkCatalog?.carriers) && sdkCatalog.carriers.length > 0 && (
                  <div className="mt-3 pt-2.5 border-t border-v4-border">
                    <div className="text-[12px] font-bold text-v4-heading mb-2">
                      {tr('Regional Carrier Adapters (Capability Matrix)', '区域尾程承运商插件（能力矩阵）')}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                      {sdkCatalog.carriers.map((ca: any) => (
                        <div key={ca.id} className="rounded-lg border border-v4-border bg-v4-surface p-2.5 text-[12px]">
                          <div className="flex items-center justify-between gap-1 font-semibold text-v4-heading">
                            <span>{tr(ca.name, ca.nameZh || ca.name)}</span>
                            <V4StatusPill label={ca.region} tone="neutral" showDot={false} />
                          </div>
                          {ca.capabilityMatrix && (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              <V4StatusPill
                                label={
                                  ca.capabilityMatrix.rateShopBasis === 'CONTRACT_RATE_CARD'
                                    ? tr('Contract Rate Card', '协议价卡估算')
                                    : tr('Live Rate API', '实时询价 API')
                                }
                                tone={ca.capabilityMatrix.rateShopBasis === 'CONTRACT_RATE_CARD' ? 'amber' : 'primary'}
                                showDot={false}
                              />
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            <V4DataTable<any>
              rowKey="id"
              loading={loading}
              dataSource={erpApps}
              columns={erpAppColumns}
              pagination={false}
              rowActions={(r) => [
                {
                  key: 'test',
                  label: tr('Test Connection', '连接测试'),
                  onClick: () => void handleTestErpApp(r),
                },
                ...(['SHOPIFY', 'AMAZON_SP_API', 'TIKTOK_SHOP', 'TEMU', 'TEMU_SEMI', 'WOOCOMMERCE'].includes(r.platform)
                  ? [
                      {
                        key: 'pull',
                        label: tr('Pull Orders', '立即拉单'),
                        onClick: () => void handlePullShopifyOrders(r),
                      },
                    ]
                  : []),
                ...(['SHOPIFY', 'AMAZON_SP_API', 'TIKTOK_SHOP', 'TEMU', 'TEMU_SEMI', 'WOOCOMMERCE'].includes(r.platform)
                  ? [
                      {
                        key: 'pushStock',
                        label: tr('Push Stock (Delta)', '增量推库存'),
                        onClick: () => void handlePushShopifyInventory(r, false),
                      },
                      ...(r.platform === 'SHOPIFY'
                        ? [
                            {
                              key: 'pushStockFull',
                              label: tr('Push Stock (Full)', '全量推库存'),
                              onClick: () => void handlePushShopifyInventory(r, true),
                            },
                          ]
                        : []),
                    ]
                  : []),
                {
                  key: 'del',
                  label: tr('Delete', '删除'),
                  danger: true,
                  onClick: () => handleDeleteErpApp(r),
                },
              ]}
            />
          </div>
        )}

        {activeTab === 'skuMappings' && (
          <V4DataTable<any>
            rowKey="id"
            loading={loading}
            dataSource={skuMappings}
            columns={skuMappingColumns}
            pagination={false}
            rowActions={(r) => [
              {
                key: 'del',
                label: tr('Delete', '删除'),
                danger: true,
                onClick: () => handleDeleteMapping(r),
              },
            ]}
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
          <Form.Item
            name="customerId"
            label={tr('Tenant Customer (blank = Warehouse Global)', '绑定货主（留空 = 仓主全局订阅，指定则严格租户隔离）')}
          >
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder={tr('Warehouse global (all customers)', '仓主全局（接收所有客户事件）')}
              options={customers.map((c) => ({ value: c.id, label: formatCustomerLabel(c) }))}
            />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={tr('New ERP / Shopify Connector', '新建外部 ERP / Shopify 店铺连接器')}
        open={appModalOpen}
        onOk={handleCreateErpApp}
        onCancel={() => setAppModalOpen(false)}
        destroyOnHidden
      >
        <Form form={appForm} layout="vertical">
          <Form.Item name="customerId" label={tr('Customer', '归属货主')} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={customers.map((c) => ({ value: c.id, label: formatCustomerLabel(c) }))} />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="platform" label={tr('Platform', '接入平台')} rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'SHOPIFY', label: tr('Shopify Storefront', 'SHOPIFY 独立站') },
                  { value: 'AMAZON_SP_API', label: tr('Amazon SP-API (FBM + FBA · SDK)', '亚马逊 SP-API（FBM + FBA · SDK）') },
                  { value: 'TIKTOK_SHOP', label: tr('TikTok Shop (SDK)', 'TikTok Shop（SDK）') },
                  { value: 'TEMU', label: tr('Temu Open API (SDK)', 'Temu 开放平台（SDK）') },
                  { value: 'TEMU_SEMI', label: tr('Temu Semi-Managed (SDK)', 'Temu 半托管（SDK）') },
                  { value: 'WOOCOMMERCE', label: tr('WooCommerce REST v3 (SDK)', 'WooCommerce 独立站（SDK）') },
                  { value: 'LINGXING', label: tr('Lingxing ERP (LINGXING)', '领星 ERP (LINGXING)') },
                  { value: 'DIANXIAOMI', label: tr('Dianxiaomi ERP (DIANXIAOMI)', '店小秘 (DIANXIAOMI)') },
                  { value: 'CUSTOM_ERP', label: tr('Custom OpenERP', '自定义 ERP') },
                ]}
              />
            </Form.Item>
            <Form.Item name="defaultWarehouseId" label={tr('Default Warehouse', '默认履约仓')} rules={[{ required: true }]}>
              <Select options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))} />
            </Form.Item>
          </div>
          <Form.Item name="shopDomainOrAppId" label={tr('Shop Domain / App ID', '店铺域名（如 brand.myshopify.com）或 ERP 标识')} rules={[{ required: true }]}>
            <Input placeholder="my-brand.myshopify.com" />
          </Form.Item>
          <Form.Item name="credentials" label={tr('Access Token / App Secret (AES-256-GCM encrypted)', 'Admin Access Token / AppSecret（加密入库）')}>
            <Input.Password placeholder="shpat_..." />
          </Form.Item>
          <Form.Item name="webhookSecret" label={tr('Shopify Webhook Secret (for HMAC verification)', 'Shopify Webhook 签名密钥（可选）')}>
            <Input.Password placeholder="whsec / shopify webhook signing secret" />
          </Form.Item>
          <Form.Item name="shopifyLocationId" label={tr('Shopify Location ID (for stock push)', 'Shopify Location ID（留空自动获取主仓）')}>
            <Input placeholder="e.g. 65544149170" className="v4-mono" />
          </Form.Item>
          <div className="flex gap-6">
            <Form.Item name="syncOrdersEnabled" label={tr('Sync Orders', '自动同步订单')} valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name="syncStockEnabled" label={tr('Sync Stock', '同步库存')} valuePropName="checked">
              <Switch />
            </Form.Item>
          </div>
        </Form>
      </Modal>

      <Modal
        title={tr('New Channel SKU / Bundle Mapping', '新增平台 SKU / 组合装拆单映射')}
        open={mappingModalOpen}
        onOk={handleCreateMapping}
        onCancel={() => setMappingModalOpen(false)}
        destroyOnHidden
      >
        <Form form={mappingForm} layout="vertical">
          <Form.Item name="customerId" label={tr('Customer', '归属货主')} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={customers.map((c) => ({ value: c.id, label: formatCustomerLabel(c) }))} />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="platform" label={tr('Platform', '平台')} rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'ALL', label: tr('ALL (All Platforms)', 'ALL（全平台通用）') },
                  { value: 'SHOPIFY', label: 'SHOPIFY' },
                  { value: 'AMAZON', label: 'AMAZON' },
                  { value: 'AMAZON_SP_API', label: 'AMAZON_SP_API' },
                  { value: 'TEMU', label: 'TEMU' },
                  { value: 'WOOCOMMERCE', label: 'WOOCOMMERCE' },
                  { value: 'LINGXING', label: 'LINGXING' },
                  { value: 'DIANXIAOMI', label: 'DIANXIAOMI' },
                  { value: 'TIKTOK_SHOP', label: 'TIKTOK_SHOP' },
                ]}
              />
            </Form.Item>
            <Form.Item name="bundleMultiplier" label={tr('Bundle Multiplier', '组合倍数（两件装填 2）')} rules={[{ required: true }]}>
              <InputNumber min={1} className="w-full" />
            </Form.Item>
          </div>
          <Form.Item name="externalSkuCode" label={tr('External SKU / Bundle Code', '店铺 MSKU / FNSKU / 组合装编码')} rules={[{ required: true }]}>
            <Input placeholder="BUNDLE-2PACK-001" />
          </Form.Item>
          <Form.Item name="externalInventoryItemId" label={tr('Shopify Inventory Item ID (Optional)', 'Shopify inventory_item_id（选填，留空自动回填）')}>
            <Input placeholder="43982174912345" className="v4-mono" />
          </Form.Item>
          <Form.Item name="productId" label={tr('Physical Warehouse Product', '映射仓内物理商品')} rules={[{ required: true }]}>
            <Select
              showSearch
              optionFilterProp="label"
              options={products
                .filter((p) => !mappingCustomerId || p.customerId === mappingCustomerId)
                .map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))}
            />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default IntegrationsPage;
