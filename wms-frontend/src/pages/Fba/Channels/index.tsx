import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, Modal, Select, Space, Table, Tabs, Tag } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { V4Card, V4PageHeader } from '../../../components/v4';

const FbaChannelsPage: React.FC = () => {
  const { tr } = useI18n();
  const [fcs, setFcs] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const [fcOpen, setFcOpen] = useState(false);
  const [prodOpen, setProdOpen] = useState(false);
  const [fcForm] = Form.useForm();
  const [prodForm] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [fRes, pRes]: any[] = await Promise.all([
        request.get('/fba/fc-addresses', { params: { includeInactive: 'true' } }),
        request.get('/fba/logistics-products', { params: { includeInactive: 'true' } }),
      ]);
      setFcs(Array.isArray(fRes?.data) ? fRes.data : []);
      setProducts(Array.isArray(pRes?.data) ? pRes.data : []);
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const saveFc = async () => {
    const v = await fcForm.validateFields();
    await request.post('/fba/fc-addresses', v);
    message.success(tr('Amazon FC address saved', 'FBA 仓库地址已保存'));
    setFcOpen(false);
    fcForm.resetFields();
    loadAll();
  };

  const saveProd = async () => {
    const v = await prodForm.validateFields();
    await request.post('/fba/logistics-products', v);
    message.success(tr('FBA logistics product created', 'FBA 物流产品已创建'));
    setProdOpen(false);
    prodForm.resetFields();
    loadAll();
  };

  return (
    <div className="space-y-4">
      <V4PageHeader
        title={tr('Amazon FC Addresses & FBA Channels', 'FBA 地址库与 FBA 物流产品')}
        subtitle={tr(
          'Maintain global Amazon Fulfillment Center codes/addresses and FBA truck/express/sea/air shipping channels.',
          '维护全球 Amazon FC 仓库代码与邮编地址库，以及 FBA 卡派/快递派/海空派专线渠道。',
        )}
        extra={
          <Space>
            <Button onClick={() => setFcOpen(true)}>{tr('Add FC Address', '维护 FC 地址')}</Button>
            <Button type="primary" onClick={() => setProdOpen(true)}>{tr('New FBA Product', '新建 FBA 物流产品')}</Button>
          </Space>
        }
      />

      <V4Card>
        <Tabs
          items={[
            {
              key: 'fcs',
              label: tr(`Amazon FC Directory (${fcs.length})`, `FBA 地址列表 (${fcs.length})`),
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  loading={loading}
                  dataSource={fcs}
                  columns={[
                    { title: 'FC Code', dataIndex: 'fcCode', render: (v) => <Tag color="blue" className="font-mono font-bold">{v}</Tag> },
                    { title: tr('Country', '国家'), dataIndex: 'countryCode' },
                    { title: tr('Province / City', '省州 / 城市'), render: (_, r) => `${r.provinceState} · ${r.city}` },
                    { title: tr('Postal', '邮编'), dataIndex: 'postalCode', render: (v) => <span className="font-mono">{v}</span> },
                    { title: tr('Address', '详细地址'), dataIndex: 'addressLine1' },
                  ]}
                />
              ),
            },
            {
              key: 'products',
              label: tr(`FBA Logistics Products (${products.length})`, `FBA 物流产品 (${products.length})`),
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  loading={loading}
                  dataSource={products}
                  columns={[
                    { title: tr('Code', '编码'), dataIndex: 'code', render: (v) => <span className="font-mono font-bold">{v}</span> },
                    { title: tr('Name', '名称'), dataIndex: 'name' },
                    { title: tr('Mode', '运输方式'), dataIndex: 'transportMode', render: (v) => <Tag color="purple">{v}</Tag> },
                    { title: tr('Countries', '覆盖国家'), dataIndex: 'countryScope', render: (v) => v || '—' },
                    { title: tr('Carrier', '承运商'), dataIndex: 'carrierName', render: (v) => v || '—' },
                    { title: tr('ETA (Days)', '时效(天)'), dataIndex: 'estimatedDays', render: (v) => v ?? '—' },
                  ]}
                />
              ),
            },
          ]}
        />
      </V4Card>

      <Modal open={fcOpen} title={tr('Upsert Amazon FC Address', '新增/更新 FBA 仓库地址')} onCancel={() => setFcOpen(false)} onOk={saveFc}>
        <Form form={fcForm} layout="vertical" initialValues={{ countryCode: 'CA', region: 'NA' }}>
          <div className="grid grid-cols-3 gap-2">
            <Form.Item name="fcCode" label="FC Code" rules={[{ required: true }]}><Input placeholder="YYZ9" /></Form.Item>
            <Form.Item name="countryCode" label="ISO2" rules={[{ required: true, len: 2 }]}><Input maxLength={2} /></Form.Item>
            <Form.Item name="provinceState" label={tr('State/Prov', '省/州')} rules={[{ required: true }]}><Input placeholder="ON" /></Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="city" label={tr('City', '城市')} rules={[{ required: true }]}><Input /></Form.Item>
            <Form.Item name="postalCode" label={tr('Postal', '邮编')} rules={[{ required: true }]}><Input /></Form.Item>
          </div>
          <Form.Item name="addressLine1" label={tr('Address', '街道地址')} rules={[{ required: true }]}><Input /></Form.Item>
        </Form>
      </Modal>

      <Modal open={prodOpen} title={tr('New FBA Logistics Product', '新建 FBA 物流产品')} onCancel={() => setProdOpen(false)} onOk={saveProd}>
        <Form form={prodForm} layout="vertical" initialValues={{ transportMode: 'TRUCK', countryScope: 'CA,US', estimatedDays: 3, maxBoxWeightKg: 22.7 }}>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="code" label={tr('Code', '产品编码')} rules={[{ required: true }]}><Input placeholder="FBA-LTL-CA" /></Form.Item>
            <Form.Item name="transportMode" label={tr('Mode', '方式')}>
              <Select options={['TRUCK', 'EXPRESS', 'SEA', 'AIR'].map((v) => ({ value: v, label: v }))} />
            </Form.Item>
          </div>
          <Form.Item name="name" label={tr('Name', '渠道名称')} rules={[{ required: true }]}><Input placeholder={tr('Canada Amazon LTL Express', '加拿大 Amazon 卡派专线')} /></Form.Item>
          <div className="grid grid-cols-3 gap-2">
            <Form.Item name="countryScope" label={tr('Countries', '覆盖国家')}><Input /></Form.Item>
            <Form.Item name="carrierName" label={tr('Carrier', '承运商')}><Input /></Form.Item>
            <Form.Item name="estimatedDays" label={tr('ETA (d)', '时效(天)')}><InputNumber min={1} className="w-full" /></Form.Item>
          </div>
        </Form>
      </Modal>
    </div>
  );
};

export default FbaChannelsPage;
