import React, { useEffect, useState } from 'react';
import { PageContainer } from '@ant-design/pro-components';
import { Card, Col, Row, Statistic, Table, Tabs, Tag, Alert, Spin } from 'antd';
import request from '../../utils/request';

interface PortalSummary {
  customer: { code: string; name: string; balance: number; creditLimit: number; settlementType?: string };
  inventory: { totalSkus: number; totalQty: number; availableQty: number; frozenQty: number };
  orders: { inProgress: number; shipped: number };
  unpaidBills: number;
  openReturns: number;
}

const CustomerPortal: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<PortalSummary | null>(null);
  const [inventory, setInventory] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [bills, setBills] = useState<any[]>([]);
  const [returns, setReturns] = useState<any[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [s, inv, ord, bill, ret]: any[] = await Promise.all([
          request.get('/portal/summary'),
          request.get('/portal/inventory', { params: { pageSize: 50 } }),
          request.get('/portal/orders', { params: { pageSize: 50 } }),
          request.get('/portal/bills', { params: { pageSize: 50 } }),
          request.get('/portal/returns', { params: { pageSize: 50 } }),
        ]);
        if (!active) return;
        setSummary(s?.data ?? null);
        setInventory(inv?.data ?? []);
        setOrders(ord?.data ?? []);
        setBills(bill?.data ?? []);
        setReturns(ret?.data ?? []);
      } catch (e: any) {
        if (active) setErrorMsg(e?.response?.data?.message || '客户门户数据加载失败，请确认账号已绑定货主档案');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return (
      <PageContainer header={{ title: '客户自助门户' }}>
        <div className="py-16 text-center"><Spin size="large" /></div>
      </PageContainer>
    );
  }

  return (
    <PageContainer
      header={{
        title: summary ? `客户自助门户 · ${summary.customer.name} (${summary.customer.code})` : '客户自助门户',
        subTitle: '多货主隔离只读视图：实时查看在库库存、出库履约进度、月结账单与退货状态',
      }}
    >
      {errorMsg && <Alert type="warning" showIcon message={errorMsg} className="mb-4" />}
      {summary && (
        <Row gutter={[16, 16]} className="mb-4">
          <Col xs={12} md={6}><Card><Statistic title="在库可用库存" value={summary.inventory.availableQty} suffix="件" /></Card></Col>
          <Col xs={12} md={6}><Card><Statistic title="在途/履约中订单" value={summary.orders.inProgress} suffix="单" /></Card></Col>
          <Col xs={12} md={6}><Card><Statistic title="已发货订单" value={summary.orders.shipped} suffix="单" /></Card></Col>
          <Col xs={12} md={6}><Card><Statistic title="账户余额" value={summary.customer.balance} precision={2} /></Card></Col>
        </Row>
      )}
      <Card>
        <Tabs
          items={[
            {
              key: 'inventory',
              label: `我的库存 (${inventory.length})`,
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  dataSource={inventory}
                  columns={[
                    { title: '仓库', dataIndex: 'warehouseCode', width: 100 },
                    { title: 'SKU', dataIndex: 'sku', width: 140 },
                    { title: '品名', dataIndex: 'productName' },
                    { title: '库位', dataIndex: 'locationCode', width: 110 },
                    { title: '可用', dataIndex: 'availableQty', width: 80 },
                    { title: '冻结', dataIndex: 'frozenQty', width: 80 },
                    { title: '效期', dataIndex: 'expiryDate', width: 120, render: (v) => (v ? String(v).slice(0, 10) : '—') },
                  ]}
                />
              ),
            },
            {
              key: 'orders',
              label: `我的出库单 (${orders.length})`,
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  dataSource={orders}
                  columns={[
                    { title: '出库单号', dataIndex: 'orderNo', width: 165 },
                    { title: '参考号', dataIndex: 'customerRef', width: 145 },
                    { title: '状态', dataIndex: 'status', width: 110, render: (v) => <Tag>{v}</Tag> },
                    { title: '承运商', dataIndex: 'carrier', width: 110 },
                    { title: '跟踪号', dataIndex: 'trackingNo', width: 165 },
                    { title: '收件人', dataIndex: 'recipientName' },
                  ]}
                />
              ),
            },
            {
              key: 'bills',
              label: `我的账单 (${bills.length})`,
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  dataSource={bills}
                  columns={[
                    { title: '账单号', dataIndex: 'billNo', width: 170 },
                    { title: '账期', dataIndex: 'period', width: 100 },
                    { title: '金额', dataIndex: 'amount', width: 110, render: (v) => Number(v).toFixed(2) },
                    {
                      title: '状态',
                      dataIndex: 'status',
                      width: 110,
                      render: (v) => (
                        <Tag color={v === 'paid' ? 'success' : v === 'partially_paid' ? 'processing' : 'warning'}>
                          {v === 'paid' ? '已结清' : v === 'partially_paid' ? '部分已付' : '待付款'}
                        </Tag>
                      ),
                    },
                    { title: '暂估', dataIndex: 'isProvisional', width: 90, render: (v) => (v ? <Tag color="orange">暂估</Tag> : <Tag color="green">已定稿</Tag>) },
                  ]}
                />
              ),
            },
            {
              key: 'returns',
              label: `我的退货 (${returns.length})`,
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  dataSource={returns}
                  columns={[
                    { title: '退货单号', dataIndex: 'returnNo', width: 165 },
                    { title: '原单号', dataIndex: 'originalOrderNo', width: 155 },
                    { title: '状态', dataIndex: 'status', width: 110, render: (v) => <Tag>{v}</Tag> },
                    { title: '预报/实收', render: (_, r) => `${r.expectedQty} / ${r.receivedQty}`, width: 110 },
                    { title: '原因', dataIndex: 'reason' },
                  ]}
                />
              ),
            },
          ]}
        />
      </Card>
    </PageContainer>
  );
};

export default CustomerPortal;
