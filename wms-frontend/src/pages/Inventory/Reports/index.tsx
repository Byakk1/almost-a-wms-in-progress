import React, { useCallback, useEffect, useState } from 'react';
import { Button, DatePicker, Select, Space, Table, Tabs, Tag } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { V4Card, V4PageHeader } from '../../../components/v4';

const { RangePicker } = DatePicker;

type ReportKey =
  | 'DAILY_SUMMARY'
  | 'DAILY_SHIPMENTS'
  | 'DAILY_SHIPPING_FEES'
  | 'INBOUND_DETAILS'
  | 'SKU_TURNOVER';

const ENDPOINT_MAP: Record<ReportKey, string> = {
  DAILY_SUMMARY: '/reports/daily-summary',
  DAILY_SHIPMENTS: '/reports/daily-shipments',
  DAILY_SHIPPING_FEES: '/reports/daily-shipping-fees',
  INBOUND_DETAILS: '/reports/inbound-details',
  SKU_TURNOVER: '/reports/sku-turnover',
};

const ReportsPage: React.FC = () => {
  const { tr } = useI18n();
  const [activeTab, setActiveTab] = useState<ReportKey>('DAILY_SUMMARY');
  const [dateRange, setDateRange] = useState<[Dayjs, Dayjs]>([dayjs().subtract(29, 'day'), dayjs()]);
  const [customerId, setCustomerId] = useState<string>('');
  const [customers, setCustomers] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    request
      .get('/customers', { params: { pageSize: 200 } })
      .then((res: any) => setCustomers(Array.isArray(res?.data) ? res.data : []))
      .catch(() => undefined);
  }, []);

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const res: any = await request.get(ENDPOINT_MAP[activeTab], {
        params: {
          startDate: dateRange[0].format('YYYY-MM-DD'),
          endDate: dateRange[1].format('YYYY-MM-DD'),
          customerId: customerId || undefined,
        },
      });
      setRows(Array.isArray(res?.data) ? res.data : []);
    } catch {
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [activeTab, dateRange, customerId]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const handleExport = async () => {
    setExporting(true);
    try {
      const res: any = await request.post('/reports/export', {
        reportType: activeTab,
        startDate: dateRange[0].format('YYYY-MM-DD'),
        endDate: dateRange[1].format('YYYY-MM-DD'),
        customerId: customerId || undefined,
      });
      message.success(
        tr(
          `Export ${res?.data?.jobNo} ready (${res?.data?.rowCount ?? 0} rows). Download from Top-Bar Exports.`,
          `报表异步导出任务 ${res?.data?.jobNo} 已生成（${res?.data?.rowCount ?? 0} 行），请在顶部「导出中心」下载`,
        ),
      );
      window.dispatchEvent(new CustomEvent('cherry-wms:exports-updated'));
    } catch {
      // handled by interceptor
    } finally {
      setExporting(false);
    }
  };

  const columnsByTab: Record<ReportKey, any[]> = {
    DAILY_SUMMARY: [
      { title: tr('Date', '日期'), dataIndex: 'date', render: (v: string) => <span className="font-mono font-semibold">{v}</span> },
      { title: tr('Inbound Orders', '入库单数'), dataIndex: 'inboundOrders' },
      { title: tr('Received Units', '实收件数'), dataIndex: 'receivedUnits' },
      { title: tr('Outbound Created', '新建出库单'), dataIndex: 'outboundCreated' },
      { title: tr('Outbound Shipped', '签出单数'), dataIndex: 'outboundShipped' },
      { title: tr('Shipped Units', '签出件数'), dataIndex: 'shippedUnits' },
      { title: tr('Returns', '退件单/件'), render: (_: any, r: any) => `${r.returnOrders} / ${r.returnUnits}` },
    ],
    DAILY_SHIPMENTS: [
      { title: tr('Date', '发货日期'), dataIndex: 'date', render: (v: string) => <span className="font-mono">{v}</span> },
      { title: tr('Carrier', '承运商'), dataIndex: 'carrier', render: (v: string) => <Tag color="blue">{v}</Tag> },
      { title: tr('Shipped Orders', '发货票数'), dataIndex: 'orderCount' },
      { title: tr('Units', '发货件数'), dataIndex: 'totalUnits' },
      { title: tr('Actual Wt (kg)', '总实重(kg)'), dataIndex: 'totalActualWeightKg' },
      { title: tr('Billing Wt (kg)', '总计费重(kg)'), dataIndex: 'totalBillingWeightKg' },
    ],
    DAILY_SHIPPING_FEES: [
      { title: tr('Date', '日期'), dataIndex: 'date', render: (v: string) => <span className="font-mono">{v}</span> },
      { title: tr('Customer', '客户'), render: (_: any, r: any) => `${r.customerCode} · ${r.customerName}` },
      { title: tr('Orders', '签出票数'), dataIndex: 'shippedOrders' },
      { title: tr('Shipping Fee', '运费/履约费'), dataIndex: 'shippingFeeTotal' },
      { title: tr('Packaging Fee', '包材费'), dataIndex: 'packagingFeeTotal' },
      { title: tr('Grand Total', '费用合计'), dataIndex: 'grandTotal', render: (v: number) => <span className="font-mono font-bold">{v}</span> },
    ],
    INBOUND_DETAILS: [
      { title: tr('Receiving No', '收货单号'), dataIndex: 'receivingNo', render: (v: string) => <span className="font-mono font-semibold">{v}</span> },
      { title: tr('Warehouse', '仓库'), dataIndex: 'warehouseCode' },
      { title: tr('Customer', '客户'), dataIndex: 'customerCode' },
      { title: 'SKU', dataIndex: 'sku', render: (v: string) => <span className="font-mono">{v}</span> },
      { title: tr('Expected', '预报'), dataIndex: 'expectedQty' },
      { title: tr('Received', '实收'), dataIndex: 'receivedQty' },
      { title: tr('Variance', '差异'), dataIndex: 'varianceQty', render: (v: number) => <Tag color={v === 0 ? 'green' : 'orange'}>{v}</Tag> },
      { title: tr('Status', '状态'), dataIndex: 'status', render: (v: string) => <Tag>{v}</Tag> },
    ],
    SKU_TURNOVER: [
      { title: 'SKU', dataIndex: 'sku', render: (v: string) => <span className="font-mono font-semibold">{v}</span> },
      { title: tr('Name', '品名'), dataIndex: 'productName' },
      { title: tr('Customer', '客户'), dataIndex: 'customerCode' },
      { title: tr('On Hand', '当前库存'), dataIndex: 'onHandQty' },
      { title: tr('Shipped Units', '周期销量'), dataIndex: 'shippedUnits' },
      { title: tr('Turnover %', '动销率'), dataIndex: 'turnoverRatePct', render: (v: number) => `${v}%` },
      { title: tr('DOS (Days)', '可售天数'), dataIndex: 'daysOfSupply', render: (v: number | null) => v ?? '∞' },
      {
        title: tr('Tier', '动销分层'),
        dataIndex: 'movementClass',
        render: (v: string) => (
          <Tag color={v === 'FAST' ? 'green' : v === 'MEDIUM' ? 'blue' : v === 'SLOW' ? 'orange' : 'red'}>
            {v}
          </Tag>
        ),
      },
    ],
  };

  return (
    <div className="space-y-4">
      <V4PageHeader
        title={tr('Warehouse Operational Reports', '仓库经营报表中心')}
        subtitle={tr(
          '5 core analytical reports with one-click async CSV export into the global Exports Drawer.',
          '仓库日报表、日发货量、日发货费用、入库明细与 SKU 动销率 5 大报表，支持一键异步导出。',
        )}
        extra={
          <Space>
            <RangePicker
              value={dateRange}
              onChange={(vals) => {
                if (vals?.[0] && vals?.[1]) setDateRange([vals[0], vals[1]]);
              }}
            />
            <Select
              allowClear
              placeholder={tr('All Customers', '全部客户')}
              style={{ width: 180 }}
              value={customerId || undefined}
              onChange={(v) => setCustomerId(v || '')}
              options={customers.map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }))}
            />
            <Button type="primary" icon={<DownloadOutlined />} loading={exporting} onClick={handleExport}>
              {tr('Export CSV', '异步导出 CSV')}
            </Button>
          </Space>
        }
      />

      <V4Card>
        <Tabs
          activeKey={activeTab}
          onChange={(k) => setActiveTab(k as ReportKey)}
          items={[
            { key: 'DAILY_SUMMARY', label: tr('Daily Summary', '仓库日报表') },
            { key: 'DAILY_SHIPMENTS', label: tr('Daily Shipments', '日发货量统计') },
            { key: 'DAILY_SHIPPING_FEES', label: tr('Daily Shipping Fees', '日发货费用统计') },
            { key: 'INBOUND_DETAILS', label: tr('Inbound Details', '入库明细') },
            { key: 'SKU_TURNOVER', label: tr('SKU Turnover', 'SKU 动销率') },
          ]}
        />
        <Table
          rowKey={(_, idx) => `${activeTab}-${idx}`}
          size="small"
          loading={loading}
          dataSource={rows}
          columns={columnsByTab[activeTab]}
          scroll={{ x: 'max-content' }}
          pagination={{ pageSize: 20 }}
        />
      </V4Card>
    </div>
  );
};

export default ReportsPage;
