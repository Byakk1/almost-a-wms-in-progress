import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Form, Input, InputNumber, Modal, Select, Space, Spin, Table, Tag } from 'antd';
import request from '../../utils/request';
import { message, modal } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import {
  EvidenceUploader,
  V4Card,
  V4ExportButton,
  V4KpiCard,
  V4PageHeader,
  V4Segmented,
  V4StatusPill,
  IconFinance,
  IconOutbound,
  IconTransit,
  IconWarehouse,
} from '../../components/v4';

interface PortalSummary {
  customer: { code: string; name: string; balance: number; creditLimit: number; settlementType?: string };
  inventory: { totalSkus: number; totalQty: number; availableQty: number; frozenQty: number };
  orders: { inProgress: number; shipped: number };
  unpaidBills: number;
  openReturns: number;
}

const CustomerPortal: React.FC = () => {
  const { tr } = useI18n();
  const [loading, setLoading] = useState(true);
  const [tabLoading, setTabLoading] = useState(false);
  const [tab, setTab] = useState<'inventory' | 'orders' | 'bills' | 'returns' | 'discrepancies' | 'claims' | 'finance' | 'ledger' | 'webhooks' | 'mappings' | 'vas'>('inventory');
  const [pageState, setPageState] = useState<Record<string, { page: number; pageSize: number; total: number }>>({
    inventory: { page: 1, pageSize: 20, total: 0 },
    orders: { page: 1, pageSize: 20, total: 0 },
    bills: { page: 1, pageSize: 20, total: 0 },
    returns: { page: 1, pageSize: 20, total: 0 },
  });
  const [summary, setSummary] = useState<PortalSummary | null>(null);
  const [announcements, setAnnouncements] = useState<any[]>([]);
  const [inventory, setInventory] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [bills, setBills] = useState<any[]>([]);
  const [returns, setReturns] = useState<any[]>([]);
  const [myClaims, setMyClaims] = useState<any[]>([]);
  const [paymentNotices, setPaymentNotices] = useState<any[]>([]);
  const [creditApps, setCreditApps] = useState<any[]>([]);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [webhooks, setWebhooks] = useState<any[]>([]);
  const [outboxEvents, setOutboxEvents] = useState<any[]>([]);
  const [mySkuMappings, setMySkuMappings] = useState<any[]>([]);
  const [myErpApps, setMyErpApps] = useState<any[]>([]);
  const [myVasOrders, setMyVasOrders] = useState<any[]>([]);
  const [myDiscrepancies, setMyDiscrepancies] = useState<any[]>([]);
  const [discEvidenceRow, setDiscEvidenceRow] = useState<any | null>(null);
  const [packEvidenceOrder, setPackEvidenceOrder] = useState<any | null>(null);
  const [products, setProducts] = useState<any[]>([]);
  const [warehouses, setWarehouses] = useState<any[]>([]);
  const [selectedInventoryIds, setSelectedInventoryIds] = useState<string[]>([]);
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [selectedBillIds, setSelectedBillIds] = useState<string[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Unclaimed parcel exact-tracking lookup
  const [lookupTracking, setLookupTracking] = useState('');
  const [lookupResults, setLookupResults] = useState<any[]>([]);
  const [claimNote, setClaimNote] = useState('');
  const [searchingClaim, setSearchingClaim] = useState(false);

  // Interactive self-service modals
  const [inboundOpen, setInboundOpen] = useState(false);
  const [outboundOpen, setOutboundOpen] = useState(false);
  const [labelOrder, setLabelOrder] = useState<any | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  const [creditOpen, setCreditOpen] = useState(false);
  const [webhookOpen, setWebhookOpen] = useState(false);
  const [revealedWhSecret, setRevealedWhSecret] = useState<string | null>(null);
  const [skuMapOpen, setSkuMapOpen] = useState(false);
  const [vasModalOpen, setVasModalOpen] = useState(false);

  const [inboundForm] = Form.useForm();
  const [outboundForm] = Form.useForm();
  const [labelForm] = Form.useForm();
  const [payForm] = Form.useForm();
  const [creditForm] = Form.useForm();
  const [webhookForm] = Form.useForm();
  const [skuMapForm] = Form.useForm();
  const [vasForm] = Form.useForm();

  const loadCore = useCallback(async () => {
    const [s, ann, prod, wh]: any[] = await Promise.all([
      request.get('/portal/summary'),
      request.get('/portal/announcements').catch(() => ({ data: { items: [] } })),
      request.get('/portal/products').catch(() => ({ data: [] })),
      request.get('/portal/warehouses').catch(() => ({ data: [] })),
    ]);
    setSummary(s?.data ?? null);
    setAnnouncements(Array.isArray(ann?.data?.items) ? ann.data.items : []);
    setProducts(Array.isArray(prod?.data) ? prod.data : []);
    setWarehouses(Array.isArray(wh?.data) ? wh.data : []);
  }, []);

  const loadTabData = useCallback(
    async (
      targetTab: typeof tab,
      opts?: { page?: number; pageSize?: number },
    ) => {
      const curPage = opts?.page ?? pageState[targetTab]?.page ?? 1;
      const curSize = opts?.pageSize ?? pageState[targetTab]?.pageSize ?? 20;
      setTabLoading(true);
      try {
        if (targetTab === 'inventory') {
          const inv: any = await request.get('/portal/inventory', { params: { page: curPage, pageSize: curSize } });
          const rows = Array.isArray(inv?.data) ? inv.data : [];
          setInventory(rows);
          setSelectedInventoryIds([]);
          setPageState((p) => ({
            ...p,
            inventory: { page: curPage, pageSize: curSize, total: Number(inv?.pagination?.total ?? rows.length) },
          }));
        } else if (targetTab === 'orders') {
          const ord: any = await request.get('/portal/orders', { params: { page: curPage, pageSize: curSize } });
          const rows = Array.isArray(ord?.data) ? ord.data : [];
          setOrders(rows);
          setSelectedOrderIds([]);
          setPageState((p) => ({
            ...p,
            orders: { page: curPage, pageSize: curSize, total: Number(ord?.pagination?.total ?? rows.length) },
          }));
        } else if (targetTab === 'bills') {
          const bill: any = await request.get('/portal/bills', { params: { page: curPage, pageSize: curSize } });
          const rows = Array.isArray(bill?.data) ? bill.data : [];
          setBills(rows);
          setSelectedBillIds([]);
          setPageState((p) => ({
            ...p,
            bills: { page: curPage, pageSize: curSize, total: Number(bill?.pagination?.total ?? rows.length) },
          }));
        } else if (targetTab === 'returns') {
          const ret: any = await request.get('/portal/returns', { params: { page: curPage, pageSize: curSize } });
          const rows = Array.isArray(ret?.data) ? ret.data : [];
          setReturns(rows);
          setPageState((p) => ({
            ...p,
            returns: { page: curPage, pageSize: curSize, total: Number(ret?.pagination?.total ?? rows.length) },
          }));
        } else if (targetTab === 'discrepancies') {
          const discRes: any = await request.get('/portal/receiving-discrepancies', { params: { pageSize: 50 } }).catch(() => ({ data: [] }));
          setMyDiscrepancies(Array.isArray(discRes?.data) ? discRes.data : []);
        } else if (targetTab === 'claims') {
          const clm: any = await request.get('/portal/unclaimed/my-claims').catch(() => ({ data: [] }));
          setMyClaims(Array.isArray(clm?.data) ? clm.data : []);
        } else if (targetTab === 'finance') {
          const [pn, ca]: any[] = await Promise.all([
            request.get('/portal/payment-notices').catch(() => ({ data: [] })),
            request.get('/portal/credit-applications').catch(() => ({ data: [] })),
          ]);
          setPaymentNotices(Array.isArray(pn?.data) ? pn.data : []);
          setCreditApps(Array.isArray(ca?.data) ? ca.data : []);
        } else if (targetTab === 'ledger') {
          const tx: any = await request.get('/portal/transactions').catch(() => ({ data: [] }));
          setTransactions(Array.isArray(tx?.data) ? tx.data : []);
        } else if (targetTab === 'webhooks') {
          const [whSubs, obEv]: any[] = await Promise.all([
            request.get('/portal/webhooks').catch(() => ({ data: [] })),
            request.get('/portal/outbox', { params: { pageSize: 30 } }).catch(() => ({ data: [] })),
          ]);
          setWebhooks(Array.isArray(whSubs?.data) ? whSubs.data : []);
          setOutboxEvents(Array.isArray(obEv?.data) ? obEv.data : []);
        } else if (targetTab === 'mappings') {
          const [maps, apps]: any[] = await Promise.all([
            request.get('/portal/sku-mappings').catch(() => ({ data: [] })),
            request.get('/portal/erp-apps').catch(() => ({ data: [] })),
          ]);
          setMySkuMappings(Array.isArray(maps?.data) ? maps.data : []);
          setMyErpApps(Array.isArray(apps?.data) ? apps.data : []);
        } else if (targetTab === 'vas') {
          const vasRes: any = await request.get('/portal/vas-orders', { params: { pageSize: 50 } }).catch(() => ({ data: [] }));
          setMyVasOrders(Array.isArray(vasRes?.data) ? vasRes.data : []);
        }
      } finally {
        setTabLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // PRD-404: Refresh summary + active tab only (replaces 18-request mount/mutation waterfall).
  const loadAll = useCallback(async () => {
    try {
      await Promise.all([loadCore(), loadTabData(tab)]);
    } catch (e: any) {
      setErrorMsg(
        e?.response?.data?.message ||
          tr('Failed to load portal data; ensure account is linked to a customer.', '客户门户数据加载失败，请确认账号已绑定货主档案'),
      );
    } finally {
      setLoading(false);
    }
  }, [loadCore, loadTabData, tab, tr]);

  useEffect(() => {
    void (async () => {
      try {
        await Promise.all([loadCore(), loadTabData('inventory')]);
      } catch (e: any) {
        setErrorMsg(
          e?.response?.data?.message ||
            tr('Failed to load portal data; ensure account is linked to a customer.', '客户门户数据加载失败，请确认账号已绑定货主档案'),
        );
      } finally {
        setLoading(false);
      }
    })();
  }, [loadCore, loadTabData, tr]);

  const handleTabChange = (nextTab: typeof tab) => {
    setTab(nextTab);
    void loadTabData(nextTab);
  };

  const handleLookupUnclaimed = async () => {
    if (!lookupTracking.trim()) return;
    setSearchingClaim(true);
    try {
      const res: any = await request.get('/portal/unclaimed/lookup', {
        params: { trackingNo: lookupTracking.trim() },
      });
      setLookupResults(Array.isArray(res?.data) ? res.data : []);
      if (!res?.data?.length) {
        message.info(tr('No matching unclaimed parcel found for that exact tracking number', '未查到匹配该精确运单号的无主包裹'));
      }
    } finally {
      setSearchingClaim(false);
    }
  };

  const handleSubmitClaim = async (parcelId: string) => {
    await request.post(`/portal/unclaimed/${parcelId}/claim`, { claimNote: claimNote.trim() || undefined });
    message.success(tr('Claim request submitted for warehouse review', '认领申请已提交，等待仓库审核确认'));
    setLookupResults([]);
    setLookupTracking('');
    setClaimNote('');
    void loadAll();
  };

  const handleCreateInbound = async () => {
    const v = await inboundForm.validateFields();
    await request.post('/portal/receiving-orders', {
      warehouseId: v.warehouseId,
      trackingNo: v.trackingNo,
      storageType: v.storageType || 'DROPSHIP',
      items: [{ productId: v.productId, expectedQty: v.expectedQty }],
    });
    message.success(tr('Inbound forecast created', '入库预报单已创建'));
    setInboundOpen(false);
    inboundForm.resetFields();
    void loadAll();
  };

  const handleCreateOutbound = async () => {
    const v = await outboundForm.validateFields();
    await request.post('/portal/outbound-orders', {
      warehouseId: v.warehouseId,
      customerRef: v.customerRef,
      carrier: v.carrier,
      recipientName: v.recipientName,
      recipientPhone: v.recipientPhone,
      recipientCountry: v.recipientCountry || 'CA',
      recipientProvince: v.recipientProvince,
      recipientCity: v.recipientCity,
      recipientZip: v.recipientZip,
      recipientAddress1: v.recipientAddress1,
      items: [{ productId: v.productId, requiredQty: v.requiredQty }],
    });
    message.success(tr('Outbound order created and routed to warehouse', '出库单已自助创建并进入仓库作业队列'));
    setOutboundOpen(false);
    outboundForm.resetFields();
    void loadAll();
  };

  const handleUploadLabel = async () => {
    if (!labelOrder) return;
    const v = await labelForm.validateFields();
    await request.post(`/portal/outbound-orders/${labelOrder.id}/labels`, {
      fileName: v.fileName,
      format: v.format || 'PDF',
      contentBase64: v.contentBase64 || btoa(v.fileName),
      carrier: v.carrier,
      trackingNo: v.trackingNo,
    });
    message.success(tr('Shipping label uploaded to order', '面单已上传并绑定至订单'));
    setLabelOrder(null);
    labelForm.resetFields();
    void loadAll();
  };

  const handleSubmitPaymentNotice = async () => {
    const v = await payForm.validateFields();
    await request.post('/portal/payment-notices', v);
    message.success(tr('Remittance notice submitted for finance review', '付款水单已提交，等待财务核销入账'));
    setPayOpen(false);
    payForm.resetFields();
    void loadAll();
  };

  const handleSubmitCreditApp = async () => {
    const v = await creditForm.validateFields();
    await request.post('/portal/credit-applications', v);
    message.success(tr('Credit limit request submitted', '信用额度申请已提交财务审核'));
    setCreditOpen(false);
    creditForm.resetFields();
    void loadAll();
  };

  if (loading) {
    return (
      <div className="py-20 text-center">
        <Spin size="large" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={
          summary
            ? `${tr('Customer Self-Service Portal', '客户自助门户')} · ${summary.customer.name} (${summary.customer.code})`
            : tr('Customer Self-Service Portal', '客户自助门户')
        }
        subtitle={tr(
          'Create inbound/outbound orders, upload labels, submit payment slips, request credit, and track inventory in real time.',
          '一站式自助建入/出库单、上传面单、提交付款水单与调额申请，实时追踪库存与账单。',
        )}
        extra={
          summary && (
            <Space wrap>
              <Button type="primary" onClick={() => setOutboundOpen(true)}>
                {tr('+ Outbound Order', '+ 自助建出库单')}
              </Button>
              <Button onClick={() => setInboundOpen(true)}>
                {tr('+ Inbound Forecast', '+ 建入库预报')}
              </Button>
              <Button onClick={() => setPayOpen(true)}>
                {tr('Submit Remittance', '提交付款水单')}
              </Button>
              <Button onClick={() => setCreditOpen(true)}>
                {tr('Request Credit', '申请信用额度')}
              </Button>
            </Space>
          )
        }
      />

      {errorMsg && <Alert type="warning" showIcon message={errorMsg} />}

      {announcements.length > 0 && (
        <div className="space-y-2">
          {announcements.slice(0, 3).map((a) => (
            <Alert
              key={a.id}
              type={a.priority === 'URGENT' ? 'error' : a.priority === 'IMPORTANT' ? 'warning' : 'info'}
              showIcon
              message={
                <span>
                  {a.isPinned && <Tag color="red">{tr('PIN', '置顶')}</Tag>}
                  <strong>{a.title}</strong>
                </span>
              }
              description={a.content}
            />
          ))}
        </div>
      )}

      {summary && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <V4KpiCard
            icon={<IconWarehouse size={22} />}
            tone="primary"
            label={tr('Available Inventory', '可用库存件数')}
            value={summary.inventory.availableQty}
            subtext={`${summary.inventory.totalSkus} SKUs · ${tr('Frozen', '冻结')} ${summary.inventory.frozenQty}`}
          />
          <V4KpiCard
            icon={<IconOutbound size={22} />}
            tone="green"
            label={tr('Active Orders', '在途/作业订单')}
            value={summary.orders.inProgress}
            subtext={`${tr('Shipped', '已发')} ${summary.orders.shipped}`}
          />
          <V4KpiCard
            icon={<IconFinance size={22} />}
            tone="amber"
            label={tr('Account Balance', '账户可用余额')}
            value={summary.customer.balance.toFixed(2)}
            subtext={`${tr('Credit Limit', '信用额度')} ${summary.customer.creditLimit.toFixed(2)}`}
          />
          <V4KpiCard
            icon={<IconTransit size={22} />}
            tone="chart2"
            label={tr('Unpaid Bills / Open RMA', '待付账单 / 退件')}
            value={`${summary.unpaidBills} / ${summary.openReturns}`}
          />
        </div>
      )}

      <V4Card>
        <div className="mb-4 overflow-x-auto">
          <V4Segmented
            value={tab}
            onChange={(v) => handleTabChange(v as any)}
            options={[
              { value: 'inventory', label: tr('Inventory', '库存') },
              { value: 'orders', label: tr('Orders', '订单') },
              { value: 'bills', label: tr('Bills', '账单') },
              { value: 'returns', label: tr('Returns', '退货') },
              { value: 'discrepancies', label: tr('Receiving Issues', '入库差异待确认') },
              { value: 'claims', label: tr('Unclaimed', '认领') },
              { value: 'finance', label: tr('Remittances & Credit', '水单与额度') },
              { value: 'ledger', label: tr('Ledger', '账户流水') },
              { value: 'webhooks', label: tr('Webhooks', 'Webhook 集成') },
              { value: 'mappings', label: tr('SKU & Stores', 'SKU 映射与店铺') },
              { value: 'vas', label: tr('VAS Services', '增值工单 (VAS)') },
            ]}
          />
        </div>

        {tab === 'inventory' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-end gap-2">
              <V4ExportButton
                entityType="INVENTORY_STOCK"
                apiPrefix="/portal/exports"
                selectedIds={selectedInventoryIds}
                onSubmitted={() => setSelectedInventoryIds([])}
                modeOptionKey="mode"
                defaultMode="DETAIL"
                modeOptions={[
                  { value: 'DETAIL', label: tr('Batch Detail', '批次库存明细') },
                  { value: 'SKU_SUMMARY', label: tr('SKU Summary', '按 SKU 汇总') },
                ]}
                label={tr('Export Inventory', '导出库存')}
              />
              <V4ExportButton
                entityType="INVENTORY_FLOW"
                apiPrefix="/portal/exports"
                label={tr('Export Stock Flow', '导出库存流水')}
              />
            </div>
            <Table<any>
              rowKey="id"
              loading={tabLoading}
              dataSource={inventory}
              pagination={{
                current: pageState.inventory.page,
                pageSize: pageState.inventory.pageSize,
                total: pageState.inventory.total,
                showSizeChanger: true,
                onChange: (page, pageSize) => void loadTabData('inventory', { page, pageSize }),
              }}
              rowSelection={{
                selectedRowKeys: selectedInventoryIds,
                onChange: (keys) => setSelectedInventoryIds(keys.map(String)),
              }}
              columns={[
                { title: tr('Warehouse', '仓库'), dataIndex: 'warehouseCode', width: 110 },
                { title: 'SKU', dataIndex: 'sku', width: 150 },
                { title: tr('Product', '商品名称'), dataIndex: 'productName' },
                { title: tr('Batch', '批次'), dataIndex: 'batchNo', render: (v) => v || '—' },
                { title: tr('Available', '可用'), dataIndex: 'availableQty', width: 95 },
                { title: tr('Frozen', '冻结'), dataIndex: 'frozenQty', width: 90 },
                { title: tr('Total', '总数'), dataIndex: 'totalQty', width: 90 },
              ]}
            />
          </div>
        )}

        {tab === 'orders' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-end gap-2">
              <V4ExportButton
                entityType="OUTBOUND_ORDER"
                apiPrefix="/portal/exports"
                selectedIds={selectedOrderIds}
                onSubmitted={() => setSelectedOrderIds([])}
                modeOptionKey="exportMode"
                defaultMode="ORDER_SUMMARY"
                modeOptions={[
                  { value: 'ORDER_SUMMARY', label: tr('Order Summary (1 row / order)', '订单汇总（1 行 / 单）') },
                  { value: 'LINE_DETAIL', label: tr('Line Detail (1 row / SKU)', 'SKU 明细展开（1 行 / SKU）') },
                ]}
                label={tr('Export Orders', '导出订单')}
              />
            </div>
            <Table<any>
              rowKey="id"
              loading={tabLoading}
              dataSource={orders}
              pagination={{
                current: pageState.orders.page,
                pageSize: pageState.orders.pageSize,
                total: pageState.orders.total,
                showSizeChanger: true,
                onChange: (page, pageSize) => void loadTabData('orders', { page, pageSize }),
              }}
              rowSelection={{
                selectedRowKeys: selectedOrderIds,
                onChange: (keys) => setSelectedOrderIds(keys.map(String)),
              }}
              columns={[
                { title: tr('Order No.', '出库单号'), dataIndex: 'orderNo', width: 165 },
                { title: tr('Ref No.', '客户参考号'), dataIndex: 'customerRef', render: (v) => v || '—' },
                { title: tr('Recipient', '收件人'), dataIndex: 'recipientName' },
                { title: tr('Carrier', '承运商'), dataIndex: 'carrier', render: (v) => v || '—' },
                { title: tr('Tracking No.', '跟踪号'), dataIndex: 'trackingNo', render: (v) => v || '—' },
                { title: tr('Status', '状态'), dataIndex: 'status', render: (v) => <V4StatusPill label={v} tone={v === 'SHIPPED' ? 'green' : 'primary'} /> },
                {
                  title: tr('Label & Evidence', '面单与留证'),
                  width: 210,
                  render: (_, r) => (
                    <Space size={4}>
                      <Button
                        size="small"
                        type="link"
                        onClick={() => {
                          setLabelOrder(r);
                          labelForm.setFieldsValue({ format: 'PDF', carrier: r.carrier, trackingNo: r.trackingNo });
                        }}
                      >
                        {tr('Upload Label', '上传面单')}
                      </Button>
                      <Button size="small" type="link" onClick={() => setPackEvidenceOrder(r)}>
                        {tr('Pack Photos', '装箱留证')}
                      </Button>
                    </Space>
                  ),
                },
              ]}
            />
          </div>
        )}

        {tab === 'bills' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-end gap-2">
              <V4ExportButton
                entityType="BILL"
                apiPrefix="/portal/exports"
                supportedFormats={['XLSX', 'PDF']}
                defaultFormat="XLSX"
                selectedIds={selectedBillIds}
                onSubmitted={() => setSelectedBillIds([])}
                label={tr('Export Bills', '导出对账单')}
              />
            </div>
            <Table<any>
              rowKey="id"
              loading={tabLoading}
              dataSource={bills}
              pagination={{
                current: pageState.bills.page,
                pageSize: pageState.bills.pageSize,
                total: pageState.bills.total,
                showSizeChanger: true,
                onChange: (page, pageSize) => void loadTabData('bills', { page, pageSize }),
              }}
              rowSelection={{
                selectedRowKeys: selectedBillIds,
                onChange: (keys) => setSelectedBillIds(keys.map(String)),
              }}
              columns={[
                { title: tr('Bill No.', '账单号'), dataIndex: 'billNo' },
                { title: tr('Period', '账期'), dataIndex: 'period' },
                {
                  title: tr('Amount', '金额'),
                  render: (_, r) => `${Number(r.amount).toFixed(2)} ${r.currency || 'CAD'}`,
                },
                {
                  title: tr('Status', '状态'),
                  dataIndex: 'status',
                  render: (v) => <Tag color={v === 'paid' ? 'green' : 'gold'}>{v}</Tag>,
                },
                {
                  title: tr('Export', '导出'),
                  width: 140,
                  render: (_, r) => (
                    <V4ExportButton
                      entityType="BILL"
                      apiPrefix="/portal/exports"
                      filters={{ billId: r.id }}
                      supportedFormats={['PDF', 'XLSX']}
                      defaultFormat="PDF"
                      size="small"
                      type="link"
                      label={tr('Download', '导出')}
                    />
                  ),
                },
              ]}
            />
          </div>
        )}

        {tab === 'returns' && (
          <Table<any>
            rowKey="id"
            dataSource={returns}
            columns={[
              { title: tr('Return No.', '退件单号'), dataIndex: 'returnNo' },
              { title: tr('Tracking', '退件运单'), dataIndex: 'trackingNo', render: (v) => v || '—' },
              { title: tr('Expected / Received', '预报/实收'), render: (_, r) => `${r.expectedQty} / ${r.receivedQty}` },
              { title: tr('Status', '状态'), dataIndex: 'status', render: (v) => <Tag>{v}</Tag> },
            ]}
          />
        )}

        {tab === 'claims' && (
          <div className="space-y-4">
            <Space wrap>
              <Input
                style={{ width: 260 }}
                value={lookupTracking}
                onChange={(e) => setLookupTracking(e.target.value)}
                onPressEnter={() => void handleLookupUnclaimed()}
                placeholder={tr('Exact tracking number to lookup...', '输入精确运单号查询无主包裹…')}
              />
              <Button type="primary" loading={searchingClaim} onClick={() => void handleLookupUnclaimed()}>
                {tr('Search Unclaimed Parcel', '精确查询认领')}
              </Button>
            </Space>
            {lookupResults.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-200 bg-blue-50/60 p-3 dark:border-blue-800 dark:bg-blue-950/30">
                <div>
                  <strong>{p.parcelNo}</strong> · {p.trackingNo} ({p.carrier || 'Unknown'}) · {p.boxCount} box
                </div>
                <Space>
                  <Input
                    size="small"
                    value={claimNote}
                    onChange={(e) => setClaimNote(e.target.value)}
                    placeholder={tr('Ownership proof note', '认领凭证说明')}
                  />
                  <Button size="small" type="primary" onClick={() => void handleSubmitClaim(p.id)}>
                    {tr('Claim Parcel', '申请认领')}
                  </Button>
                </Space>
              </div>
            ))}
            <Table<any>
              rowKey="id"
              dataSource={myClaims}
              columns={[
                { title: tr('Parcel No.', '无主单号'), dataIndex: 'parcelNo' },
                { title: tr('Tracking No.', '运单号'), dataIndex: 'trackingNo' },
                { title: tr('Status', '状态'), dataIndex: 'status', render: (v) => <Tag color="blue">{v}</Tag> },
                { title: tr('Note', '认领备注'), dataIndex: 'claimNote', render: (v) => v || '—' },
              ]}
            />
          </div>
        )}

        {tab === 'finance' && (
          <div className="space-y-6">
            <div>
              <h4 className="mb-2 font-semibold">{tr('My Payment Remittance Notices', '我提交的付款水单')}</h4>
              <Table<any>
                rowKey="id"
                size="small"
                pagination={false}
                dataSource={paymentNotices}
                columns={[
                  { title: tr('Notice No.', '水单编号'), dataIndex: 'noticeNo' },
                  { title: tr('Remitted', '汇款金额'), render: (_, r) => `${Number(r.remitAmount).toFixed(2)} ${r.remitCurrency}` },
                  { title: tr('Credited', '折算入账'), render: (_, r) => `${Number(r.creditedAmount).toFixed(2)} ${r.creditedCurrency}` },
                  { title: tr('Ref No.', '银行流水'), dataIndex: 'referenceNo', render: (v) => v || '—' },
                  { title: tr('Status', '状态'), dataIndex: 'status', render: (v) => <Tag color={v === 'VERIFIED' ? 'green' : v === 'REJECTED' ? 'red' : 'gold'}>{v}</Tag> },
                ]}
              />
            </div>
            <div>
              <h4 className="mb-2 font-semibold">{tr('My Credit Limit Applications', '我的信用额度申请')}</h4>
              <Table<any>
                rowKey="id"
                size="small"
                pagination={false}
                dataSource={creditApps}
                columns={[
                  { title: tr('App No.', '申请单号'), dataIndex: 'applicationNo' },
                  { title: tr('Current -> Requested', '原额度 → 申请额度'), render: (_, r) => `${Number(r.currentLimit).toFixed(2)} → ${Number(r.requestedLimit).toFixed(2)}` },
                  { title: tr('Reason', '申请理由'), dataIndex: 'reason' },
                  { title: tr('Status', '状态'), dataIndex: 'status', render: (v) => <Tag color={v === 'APPROVED' ? 'green' : v === 'REJECTED' ? 'red' : 'gold'}>{v}</Tag> },
                ]}
              />
            </div>
          </div>
        )}

        {tab === 'ledger' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-end gap-2">
              <V4ExportButton
                entityType="ACCOUNT_FLOW"
                apiPrefix="/portal/exports"
                supportedFormats={['XLSX', 'CSV']}
                defaultFormat="XLSX"
                label={tr('Export Account Flow', '导出账户流水')}
              />
            </div>
            <Table<any>
              rowKey="id"
              dataSource={transactions}
              columns={[
                { title: tr('Type', '交易类型'), dataIndex: 'type', width: 130, render: (v) => <Tag>{v}</Tag> },
                {
                  title: tr('Amount', '变动金额'),
                  dataIndex: 'amount',
                  width: 150,
                  render: (v, r) => (
                    <strong className={Number(v) >= 0 ? 'text-emerald-600' : 'text-rose-600'}>
                      {Number(v).toFixed(2)} {r.currency || ''}
                    </strong>
                  ),
                },
                { title: tr('Description', '说明'), dataIndex: 'description' },
                { title: tr('Time', '时间'), dataIndex: 'createdAt', width: 175, render: (v) => String(v).slice(0, 19).replace('T', ' ') },
              ]}
            />
          </div>
        )}

        {tab === 'webhooks' && (
          <div className="space-y-5">
            {revealedWhSecret && (
              <Alert
                type="warning"
                showIcon
                closable
                onClose={() => setRevealedWhSecret(null)}
                message={tr('Webhook Signing Secret (shown once)', 'Webhook 签名密钥（仅显示一次，请立即保存）')}
                description={<code className="v4-mono text-[12px]">{revealedWhSecret}</code>}
              />
            )}
            <div className="flex items-center justify-between">
              <h4 className="font-semibold">{tr('My Tenant Webhook Subscriptions', '我的租户隔离 Webhook 订阅')}</h4>
              <Button
                type="primary"
                onClick={() => {
                  webhookForm.resetFields();
                  webhookForm.setFieldsValue({ events: 'ORDER_CREATED,ORDER_LABEL_GENERATED,ORDER_SHIPPED,ORDER_CANCELLED' });
                  setWebhookOpen(true);
                }}
              >
                {tr('New Webhook', '新建 Webhook')}
              </Button>
            </div>
            <Table<any>
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={webhooks}
              columns={[
                { title: tr('Name', '名称'), dataIndex: 'name', width: 160 },
                { title: tr('Callback URL', '回调地址'), dataIndex: 'url', render: (v) => <span className="v4-mono text-[12px] break-all">{v}</span> },
                { title: tr('Events', '订阅事件'), dataIndex: 'events', width: 220, render: (v) => <span className="v4-mono text-[12px]">{v}</span> },
                { title: tr('Secret Prefix', '密钥前缀'), dataIndex: 'secret', width: 130, render: (v) => <span className="v4-mono text-[12px]">{v}</span> },
                {
                  title: tr('Action', '操作'),
                  width: 90,
                  render: (_, r) => (
                    <Button
                      size="small"
                      danger
                      onClick={() =>
                        modal.confirm({
                          title: tr(`Delete webhook "${r.name}"?`, `确认删除 Webhook「${r.name}」？`),
                          okButtonProps: { danger: true },
                          onOk: async () => {
                            await request.delete(`/portal/webhooks/${r.id}`);
                            message.success(tr('Webhook deleted', '已删除 Webhook'));
                            await loadAll();
                          },
                        })
                      }
                    >
                      {tr('Delete', '删除')}
                    </Button>
                  ),
                },
              ]}
            />
            <div>
              <h4 className="mb-2 font-semibold">{tr('Recent Outbox Delivery Log (My Events Only)', '我的订单事件投递记录')}</h4>
              <Table<any>
                rowKey="id"
                size="small"
                pagination={{ pageSize: 10 }}
                dataSource={outboxEvents}
                columns={[
                  { title: tr('Event', '事件类型'), dataIndex: 'eventType', width: 185, render: (v) => <Tag color="blue">{v}</Tag> },
                  { title: tr('Entity', '单据'), width: 180, render: (_, r) => <span className="v4-mono text-[12px]">{r.entityType}/{String(r.entityId).slice(0, 10)}</span> },
                  {
                    title: tr('Status', '投递状态'),
                    dataIndex: 'status',
                    width: 120,
                    render: (v) => <Tag color={v === 'DELIVERED' ? 'green' : v === 'DEAD_LETTER' ? 'red' : 'gold'}>{v}</Tag>,
                  },
                  { title: tr('Attempts', '重试次数'), width: 90, render: (_, r) => `${r.attempts}/${r.maxAttempts}` },
                  { title: tr('Last Error', '错误信息'), dataIndex: 'lastError', render: (v) => v || '—' },
                  { title: tr('Time', '时间'), dataIndex: 'createdAt', width: 165, render: (v) => String(v).slice(0, 19).replace('T', ' ') },
                ]}
              />
            </div>
          </div>
        )}

        {tab === 'mappings' && (
          <div className="space-y-5">
            <div className="flex items-center justify-between">
              <h4 className="font-semibold">{tr('My Channel SKU & Bundle Split Mappings', '我的平台 SKU 别名与组合装拆单映射')}</h4>
              <Button
                type="primary"
                onClick={() => {
                  skuMapForm.resetFields();
                  skuMapForm.setFieldsValue({ platform: 'ALL', bundleMultiplier: 1 });
                  setSkuMapOpen(true);
                }}
              >
                {tr('Add SKU / Bundle Mapping', '新增 SKU/组合装映射')}
              </Button>
            </div>
            <Table<any>
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={mySkuMappings}
              columns={[
                { title: tr('Platform', '平台'), dataIndex: 'platform', width: 115, render: (v) => <Tag>{v}</Tag> },
                { title: tr('Storefront / Bundle SKU', '外部 SKU / 组合装编码'), dataIndex: 'externalSkuCode', render: (v) => <code className="v4-mono font-semibold">{v}</code> },
                { title: tr('Warehouse Physical SKU', '仓内物理商品'), render: (_, r) => `${r.productSku} · ${r.productName || ''}` },
                { title: tr('Multiplier', '拆单倍数'), dataIndex: 'bundleMultiplier', width: 100, render: (v) => <Tag color={v > 1 ? 'gold' : 'green'}>× {v}</Tag> },
                {
                  title: tr('Action', '操作'),
                  width: 90,
                  render: (_, r) => (
                    <Button
                      size="small"
                      danger
                      onClick={() =>
                        modal.confirm({
                          title: tr(`Delete mapping "${r.externalSkuCode}"?`, `确认删除映射「${r.externalSkuCode}」？`),
                          okButtonProps: { danger: true },
                          onOk: async () => {
                            await request.delete(`/portal/sku-mappings/${r.id}`);
                            message.success(tr('Mapping deleted', '映射已删除'));
                            await loadAll();
                          },
                        })
                      }
                    >
                      {tr('Delete', '删除')}
                    </Button>
                  ),
                },
              ]}
            />
            <div>
              <h4 className="mb-2 font-semibold">{tr('Connected Stores & ERP Apps', '已绑定的独立站 / ERP 连接器')}</h4>
              <Table<any>
                rowKey="id"
                size="small"
                pagination={false}
                dataSource={myErpApps}
                columns={[
                  { title: tr('Platform', '平台'), dataIndex: 'platform', width: 120, render: (v) => <Tag color="blue">{v}</Tag> },
                  { title: tr('Shop Domain / App ID', '店铺域名 / 应用标识'), dataIndex: 'shopDomainOrAppId', render: (v) => <span className="v4-mono text-[12px]">{v}</span> },
                  { title: tr('Warehouse', '默认发货仓'), dataIndex: 'warehouseCode', width: 120 },
                  { title: tr('Status', '状态'), dataIndex: 'status', width: 110, render: (v) => <Tag color={v === 'ACTIVE' ? 'green' : 'red'}>{v}</Tag> },
                  { title: tr('Last Sync', '最近同步'), dataIndex: 'lastOrderSyncAt', width: 170, render: (v) => (v ? String(v).slice(0, 19).replace('T', ' ') : '—') },
                ]}
              />
            </div>
          </div>
        )}

        {tab === 'vas' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="font-semibold">{tr('My Value-Added Service (VAS) Work Orders', '我的增值服务工单（换标 / 翻新 / 组合拆装）')}</h4>
              <Button
                type="primary"
                onClick={() => {
                  vasForm.resetFields();
                  vasForm.setFieldsValue({ vasType: 'FNSKU_RELABEL', fromInventoryStatus: 'QUALIFIED', plannedQty: 10 });
                  setVasModalOpen(true);
                }}
              >
                {tr('Request VAS Service', '自助提 VAS 工单')}
              </Button>
            </div>
            <Table<any>
              rowKey="id"
              size="small"
              dataSource={myVasOrders}
              columns={[
                { title: tr('VAS No.', '工单号'), dataIndex: 'vasNo', width: 160, render: (v) => <span className="v4-mono font-bold">{v}</span> },
                { title: tr('Type', '服务类型'), dataIndex: 'vasType', width: 145, render: (v) => <Tag color="purple">{v}</Tag> },
                { title: tr('Warehouse', '仓库'), width: 105, render: (_, r) => r.warehouse?.code || '—' },
                {
                  title: tr('Status', '状态'),
                  dataIndex: 'status',
                  width: 165,
                  render: (v) => (
                    <Tag color={v === 'COMPLETED' ? 'green' : v === 'QUOTED_PENDING_CONFIRM' ? 'gold' : v === 'CANCELLED' ? 'red' : 'blue'}>
                      {v}
                    </Tag>
                  ),
                },
                {
                  title: tr('Quote / Actual Fee', '报价 / 实收'),
                  width: 150,
                  render: (_, r) => `${r.quotedAmount != null ? `${Number(r.quotedAmount).toFixed(2)} / ` : ''}${Number(r.actualFeeAmount ?? 0).toFixed(2)} ${r.currency}`,
                },
                {
                  title: tr('Action', '操作'),
                  width: 190,
                  render: (_, r) => (
                    <Space size={4}>
                      {r.status === 'QUOTED_PENDING_CONFIRM' && (
                        <Button
                          size="small"
                          type="primary"
                          onClick={async () => {
                            await request.post(`/portal/vas-orders/${r.id}/confirm-quote`);
                            message.success(tr('Quote confirmed & materials frozen', '已确认报价并锁库备料'));
                            await loadAll();
                          }}
                        >
                          {tr('Approve Quote', '确认报价')}
                        </Button>
                      )}
                      {['DRAFT', 'QUOTED_PENDING_CONFIRM'].includes(r.status) && (
                        <Button
                          size="small"
                          danger
                          onClick={async () => {
                            await request.post(`/portal/vas-orders/${r.id}/cancel`, { reason: 'Customer cancelled in Portal' });
                            message.success(tr('VAS order cancelled', '工单已取消'));
                            await loadAll();
                          }}
                        >
                          {tr('Cancel', '取消')}
                        </Button>
                      )}
                    </Space>
                  ),
                },
              ]}
            />
          </div>
        )}
        {tab === 'discrepancies' && (
          <div className="space-y-3">
            <Alert
              type="info"
              showIcon
              message={tr(
                'Review inbound shortages, damaged units, or unplanned SKUs and confirm your preferred disposition.',
                '查看仓库入库验货发现的少收、破损或未预报商品差异及现场照片留证，并在线确认处置方案。',
              )}
            />
            <Table<any>
              rowKey="id"
              size="small"
              dataSource={myDiscrepancies}
              columns={[
                { title: tr('Discrepancy No', '差异单号'), dataIndex: 'discrepancyNo', width: 160, render: (v) => <span className="v4-mono font-bold">{v}</span> },
                { title: tr('Receiving No', '收货单号'), width: 150, render: (_, r) => <span className="v4-mono">{r.receivingOrder?.receivingNo || '—'}</span> },
                { title: 'SKU', width: 140, render: (_, r) => <span className="v4-mono">{r.product?.sku || '—'}</span> },
                { title: tr('Type', '类型'), dataIndex: 'type', width: 130, render: (v) => <Tag color="orange">{v}</Tag> },
                { title: tr('Affected', '差异数'), dataIndex: 'affectedQty', width: 85, render: (v) => <span className="v4-mono font-bold text-v4-red">{v}</span> },
                { title: tr('Status', '状态'), dataIndex: 'status', width: 135, render: (v) => <Tag color={v === 'RESOLVED' ? 'green' : v === 'WAITING_CUSTOMER' ? 'gold' : 'blue'}>{v}</Tag> },
                { title: tr('Decision', '已选方案'), dataIndex: 'customerDecision', width: 140, render: (v) => v || '—' },
                {
                  title: tr('Action', '操作'),
                  width: 280,
                  render: (_, r) => (
                    <Space size={4} wrap>
                      <Button size="small" onClick={() => setDiscEvidenceRow(r)}>
                        {tr('Photos', '查看留证')}
                      </Button>
                      {['OPEN', 'WAITING_CUSTOMER'].includes(r.status) && (
                        <>
                          <Button
                            size="small"
                            type="primary"
                            onClick={async () => {
                              await request.post(`/portal/receiving-discrepancies/${r.id}/decide`, {
                                decision: 'ACCEPT_TO_STOCK',
                                note: 'Confirmed in Customer Portal',
                              });
                              message.success(tr('Confirmed: Accept to Stock', '已确认转良品入库'));
                              await loadAll();
                            }}
                          >
                            {tr('Accept Stock', '转良品')}
                          </Button>
                          <Button
                            size="small"
                            danger
                            onClick={async () => {
                              await request.post(`/portal/receiving-discrepancies/${r.id}/decide`, {
                                decision: 'SCRAP',
                                note: 'Confirmed scrap in Customer Portal',
                              });
                              message.success(tr('Confirmed: Scrap', '已确认销毁'));
                              await loadAll();
                            }}
                          >
                            {tr('Scrap', '销毁')}
                          </Button>
                          <Button
                            size="small"
                            onClick={async () => {
                              await request.post(`/portal/receiving-discrepancies/${r.id}/decide`, {
                                decision: 'RETURN_TO_SUPPLIER',
                                note: 'Confirmed return in Customer Portal',
                              });
                              message.success(tr('Confirmed: Return to Supplier', '已确认退运'));
                              await loadAll();
                            }}
                          >
                            {tr('Return', '退运')}
                          </Button>
                        </>
                      )}
                    </Space>
                  ),
                },
              ]}
            />
          </div>
        )}
      </V4Card>

      <Modal
        title={
          packEvidenceOrder
            ? `${tr('Packing Evidence', '装箱照片/视频留证')} · ${packEvidenceOrder.orderNo}`
            : tr('Packing Evidence', '装箱留证')
        }
        open={Boolean(packEvidenceOrder)}
        footer={null}
        onCancel={() => setPackEvidenceOrder(null)}
        width={680}
      >
        {packEvidenceOrder && (
          <EvidenceUploader entityType="PACK" entityId={packEvidenceOrder.id} readOnlyPortal />
        )}
      </Modal>

      <Modal
        title={discEvidenceRow ? `${tr('Evidence', '现场留证')} · ${discEvidenceRow.discrepancyNo}` : tr('Evidence', '现场留证')}
        open={Boolean(discEvidenceRow)}
        footer={null}
        onCancel={() => setDiscEvidenceRow(null)}
        width={640}
      >
        {discEvidenceRow && (
          <div className="space-y-4">
            <EvidenceUploader
              entityType="RECEIVING_DISCREPANCY"
              entityId={discEvidenceRow.id}
              readOnlyPortal
            />
            {discEvidenceRow.receivingOrderId && (
              <EvidenceUploader
                entityType="RECEIVING_ORDER"
                entityId={discEvidenceRow.receivingOrderId}
                readOnlyPortal
              />
            )}
          </div>
        )}
      </Modal>

      {/* Self-service Inbound Forecast */}
      <Modal title={tr('Create Inbound Forecast', '自助新建入库预报单')} open={inboundOpen} onOk={handleCreateInbound} onCancel={() => setInboundOpen(false)}>
        <Form form={inboundForm} layout="vertical">
          <Form.Item name="warehouseId" label={tr('Target Warehouse', '目标海外仓')} rules={[{ required: true }]}>
            <Select options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))} />
          </Form.Item>
          <Form.Item name="productId" label={tr('My SKU', '入库商品 SKU')} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={products.map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))} />
          </Form.Item>
          <Form.Item name="expectedQty" label={tr('Expected Quantity', '预报数量')} rules={[{ required: true }]} initialValue={10}>
            <InputNumber min={1} className="w-full" />
          </Form.Item>
          <Form.Item name="trackingNo" label={tr('Inbound Tracking No.', '头程/快递运单号')}>
            <Input />
          </Form.Item>
        </Form>
      </Modal>

      {/* Self-service Outbound Order */}
      <Modal title={tr('Create Outbound Order', '自助新建出库单')} open={outboundOpen} onOk={handleCreateOutbound} onCancel={() => setOutboundOpen(false)}>
        <Form form={outboundForm} layout="vertical">
          <Form.Item name="warehouseId" label={tr('Fulfillment Warehouse', '发货仓库')} rules={[{ required: true }]}>
            <Select options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))} />
          </Form.Item>
          <Form.Item name="productId" label={tr('My SKU', '发货 SKU')} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={products.map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))} />
          </Form.Item>
          <Form.Item name="requiredQty" label={tr('Quantity', '数量')} rules={[{ required: true }]} initialValue={1}>
            <InputNumber min={1} className="w-full" />
          </Form.Item>
          <Form.Item name="customerRef" label={tr('Client Reference No.', '客户参考单号')}>
            <Input />
          </Form.Item>
          <Form.Item name="recipientName" label={tr('Recipient Name', '收件人')} rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Space className="w-full">
            <Form.Item name="recipientCountry" label={tr('Country', '国家')} initialValue="CA"><Input style={{ width: 90 }} /></Form.Item>
            <Form.Item name="recipientProvince" label={tr('Province/State', '省/州')}><Input style={{ width: 120 }} /></Form.Item>
            <Form.Item name="recipientZip" label={tr('Postal Code', '邮编')}><Input style={{ width: 120 }} /></Form.Item>
          </Space>
          <Form.Item name="recipientAddress1" label={tr('Street Address', '详细地址')}><Input /></Form.Item>
        </Form>
      </Modal>

      {/* Self-service Upload Label */}
      <Modal title={tr(`Upload Label · ${labelOrder?.orderNo ?? ''}`, `上传面单 · ${labelOrder?.orderNo ?? ''}`)} open={Boolean(labelOrder)} onOk={handleUploadLabel} onCancel={() => setLabelOrder(null)}>
        <Form form={labelForm} layout="vertical">
          <Form.Item name="fileName" label={tr('Label File Name', '面单文件名')} rules={[{ required: true }]} initialValue="shipping-label.pdf">
            <Input />
          </Form.Item>
          <Form.Item name="format" label={tr('Format', '格式')} initialValue="PDF">
            <Select options={[{ value: 'PDF', label: 'PDF' }, { value: 'ZPL', label: 'ZPL' }, { value: 'PNG', label: 'PNG' }]} />
          </Form.Item>
          <Form.Item name="carrier" label={tr('Carrier', '承运商')}><Input /></Form.Item>
          <Form.Item name="trackingNo" label={tr('Tracking No.', '跟踪号')}><Input /></Form.Item>
          <Form.Item name="contentBase64" label={tr('Base64 Payload (optional for demo)', '面单 Base64 内容')}>
            <Input.TextArea rows={2} placeholder="JVBERi0xLjQK..." />
          </Form.Item>
        </Form>
      </Modal>

      {/* Self-service Payment Remittance */}
      <Modal title={tr('Submit Payment Remittance Notice', '提交付款水单通知')} open={payOpen} onOk={handleSubmitPaymentNotice} onCancel={() => setPayOpen(false)}>
        <Form form={payForm} layout="vertical">
          <Form.Item name="billId" label={tr('Settle Specific Bill (Optional)', '关联核销账单（可选）')}>
            <Select allowClear options={bills.filter((b) => b.status !== 'paid').map((b) => ({ value: b.id, label: `${b.billNo} (${b.period}) · ${Number(b.amount).toFixed(2)}` }))} />
          </Form.Item>
          <Space className="w-full">
            <Form.Item name="remitCurrency" label={tr('Currency', '汇款币种')} initialValue="USD">
              <Select style={{ width: 110 }} options={[{ value: 'CAD', label: 'CAD' }, { value: 'USD', label: 'USD' }, { value: 'CNY', label: 'CNY' }, { value: 'EUR', label: 'EUR' }]} />
            </Form.Item>
            <Form.Item name="remitAmount" label={tr('Amount', '汇款金额')} rules={[{ required: true }]}>
              <InputNumber min={0.01} style={{ width: 200 }} />
            </Form.Item>
          </Space>
          <Form.Item name="referenceNo" label={tr('Bank Wire / e-Transfer Reference', '银行流水/水单号')} rules={[{ required: true }]}>
            <Input placeholder="WIRE-2026-8899" />
          </Form.Item>
          <Form.Item name="remark" label={tr('Remark', '备注')}><Input /></Form.Item>
        </Form>
      </Modal>

      {/* Self-service Credit Limit Request */}
      <Modal title={tr('Apply for Credit Limit Adjustment', '申请调整信用额度')} open={creditOpen} onOk={handleSubmitCreditApp} onCancel={() => setCreditOpen(false)}>
        <Form form={creditForm} layout="vertical">
          <Form.Item name="requestedLimit" label={tr('Requested Credit Limit', '申请新信用额度')} rules={[{ required: true }]}>
            <InputNumber min={0} step={500} className="w-full" />
          </Form.Item>
          <Form.Item name="reason" label={tr('Business Reason', '申请说明')} rules={[{ required: true }]}>
            <Input.TextArea rows={3} placeholder="Peak season volume growth" />
          </Form.Item>
        </Form>
      </Modal>

      {/* Self-service Tenant Webhook */}
      <Modal
        title={tr('New Tenant Webhook Subscription', '自助新建租户 Webhook 订阅')}
        open={webhookOpen}
        onCancel={() => setWebhookOpen(false)}
        onOk={async () => {
          const vals = await webhookForm.validateFields();
          const res: any = await request.post('/portal/webhooks', vals);
          setRevealedWhSecret(res?.data?.secret ?? null);
          message.success(tr('Webhook created', 'Webhook 创建成功'));
          setWebhookOpen(false);
          await loadAll();
        }}
      >
        <Form form={webhookForm} layout="vertical">
          <Form.Item name="name" label={tr('Subscription Name', '订阅名称')} rules={[{ required: true }]}>
            <Input placeholder={tr('e.g. Shopify / ERP Fulfillment Sync', '例如 ERP 订单与发货回传')} />
          </Form.Item>
          <Form.Item name="url" label={tr('HTTPS Callback URL', '回调 URL（公网地址）')} rules={[{ required: true }]}>
            <Input placeholder="https://erp.example.com/webhooks/cherry-wms" />
          </Form.Item>
          <Form.Item name="events" label={tr('Events (comma-separated or *)', '订阅事件（逗号分隔或 *）')}>
            <Input placeholder="ORDER_CREATED,ORDER_LABEL_GENERATED,ORDER_SHIPPED,ORDER_CANCELLED" />
          </Form.Item>
        </Form>
      </Modal>

      {/* Self-service SKU / Bundle Mapping */}
      <Modal
        title={tr('Add Channel SKU / Bundle Mapping', '自助新增平台 SKU / 组合装映射')}
        open={skuMapOpen}
        onCancel={() => setSkuMapOpen(false)}
        onOk={async () => {
          const vals = await skuMapForm.validateFields();
          await request.post('/portal/sku-mappings', vals);
          message.success(tr('Mapping added', 'SKU 映射已添加'));
          setSkuMapOpen(false);
          await loadAll();
        }}
      >
        <Form form={skuMapForm} layout="vertical">
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="platform" label={tr('Platform', '平台')} rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'ALL', label: tr('ALL (All Platforms)', 'ALL（全平台）') },
                  { value: 'SHOPIFY', label: 'SHOPIFY' },
                  { value: 'AMAZON', label: 'AMAZON' },
                  { value: 'TEMU', label: 'TEMU' },
                  { value: 'LINGXING', label: 'LINGXING' },
                  { value: 'DIANXIAOMI', label: 'DIANXIAOMI' },
                ]}
              />
            </Form.Item>
            <Form.Item name="bundleMultiplier" label={tr('Multiplier', '组合倍数（两件装填 2）')} rules={[{ required: true }]}>
              <InputNumber min={1} className="w-full" />
            </Form.Item>
          </div>
          <Form.Item name="externalSkuCode" label={tr('Storefront / Bundle SKU', '外部平台 SKU / 组合装编码')} rules={[{ required: true }]}>
            <Input placeholder="COMBO-KIT-A" />
          </Form.Item>
          <Form.Item name="productId" label={tr('Physical Product', '仓内物理商品')} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={products.map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))} />
          </Form.Item>
        </Form>
      </Modal>

      {/* Self-service VAS Work Order Request */}
      <Modal
        title={tr('Request Value-Added Service (VAS)', '自助提交增值服务工单')}
        open={vasModalOpen}
        onCancel={() => setVasModalOpen(false)}
        onOk={async () => {
          const vals = await vasForm.validateFields();
          await request.post('/portal/vas-orders', {
            warehouseId: vals.warehouseId,
            vasType: vals.vasType,
            remark: vals.remark,
            lines: [
              {
                direction: 'CONSUME_SOURCE',
                productId: vals.sourceProductId,
                fromInventoryStatus: vals.fromInventoryStatus || 'QUALIFIED',
                plannedQty: vals.plannedQty,
              },
              {
                direction: 'PRODUCE_TARGET',
                productId: vals.targetProductId || vals.sourceProductId,
                newFnsku: vals.newFnsku || undefined,
                plannedQty: vals.plannedQty,
              },
            ],
          });
          message.success(tr('VAS work order submitted', '增值服务工单已提交，等待仓库报价或审核锁库'));
          setVasModalOpen(false);
          await loadAll();
        }}
      >
        <Form form={vasForm} layout="vertical">
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="warehouseId" label={tr('Warehouse', '所在海外仓')} rules={[{ required: true }]}>
              <Select options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))} />
            </Form.Item>
            <Form.Item name="vasType" label={tr('Service Type', '服务类型')} rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'FNSKU_RELABEL', label: tr('FNSKU Relabel', 'FNSKU 换标') },
                  { value: 'RMA_REFURBISH', label: tr('RMA Refurbish', '退件翻新质检') },
                  { value: 'KITTING', label: tr('Kitting', '组合装打包') },
                  { value: 'DEKITTING', label: tr('Dekitting', '组合拆包') },
                  { value: 'PHOTO_INSPECT', label: tr('Photo Inspect', '拍照清点') },
                ]}
              />
            </Form.Item>
          </div>
          <Form.Item name="sourceProductId" label={tr('Source SKU', '原商品 SKU')} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={products.map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))} />
          </Form.Item>
          <Form.Item name="targetProductId" label={tr('Target SKU (leave blank if same SKU)', '目标新 SKU（同 SKU 换标/翻新可留空）')}>
            <Select allowClear showSearch optionFilterProp="label" options={products.map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))} />
          </Form.Item>
          <div className="grid grid-cols-3 gap-3">
            <Form.Item name="fromInventoryStatus" label={tr('Source Status', '源库存状态')}>
              <Select options={[{ value: 'QUALIFIED', label: tr('Qualified', '合格品') }, { value: 'DAMAGED', label: tr('Damaged', '退件残品') }]} />
            </Form.Item>
            <Form.Item name="plannedQty" label={tr('Quantity', '作业数量')} rules={[{ required: true }]}>
              <InputNumber min={1} className="w-full" />
            </Form.Item>
            <Form.Item name="newFnsku" label={tr('New FNSKU', '新 FNSKU')}>
              <Input placeholder="X001ABC123" />
            </Form.Item>
          </div>
          <Form.Item name="remark" label={tr('Instructions', '操作说明')}>
            <Input.TextArea rows={2} placeholder={tr('Specify label placement or inspection criteria', '填写换标位置或翻新要求')} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default CustomerPortal;
