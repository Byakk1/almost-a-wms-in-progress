import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, Modal, Space, Table, Tabs, Tag } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { V4Card, V4PageHeader } from '../../../components/v4';

interface OdaRow {
  id: string;
  countryCode: string;
  postalPrefix: string;
  carrierCode: string;
  surchargeAmount?: number | string | null;
  currency: string;
  regionName?: string | null;
}

interface GeoAliasRow {
  id: string;
  countryCode: string;
  canonicalCode: string;
  aliasName: string;
  cityName?: string | null;
}

const LogisticsGeoPage: React.FC = () => {
  const { tr } = useI18n();
  const [odaRows, setOdaRows] = useState<OdaRow[]>([]);
  const [aliasRows, setAliasRows] = useState<GeoAliasRow[]>([]);
  const [loading, setLoading] = useState(false);

  const [odaBulkOpen, setOdaBulkOpen] = useState(false);
  const [aliasOpen, setAliasOpen] = useState(false);
  const [odaForm] = Form.useForm();
  const [aliasForm] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [oRes, aRes]: any[] = await Promise.all([
        request.get('/logistics/oda-areas'),
        request.get('/logistics/geo-aliases'),
      ]);
      setOdaRows(Array.isArray(oRes?.data) ? oRes.data : []);
      setAliasRows(Array.isArray(aRes?.data) ? aRes.data : []);
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleBulkOda = async () => {
    const v = await odaForm.validateFields();
    const res: any = await request.post('/logistics/oda-areas/bulk-import', v);
    message.success(tr(`Imported ${res?.data?.importedCount ?? 0} ODA prefixes`, `已批量导入 ${res?.data?.importedCount ?? 0} 条 ODA 偏远前缀`));
    setOdaBulkOpen(false);
    odaForm.resetFields();
    loadAll();
  };

  const handleDeleteOda = async (id: string) => {
    await request.delete(`/logistics/oda-areas/${id}`);
    message.success(tr('Deleted', '已删除'));
    loadAll();
  };

  const handleUpsertAlias = async () => {
    const v = await aliasForm.validateFields();
    await request.post('/logistics/geo-aliases', v);
    message.success(tr('Region alias saved', '地区简码映射已保存'));
    setAliasOpen(false);
    aliasForm.resetFields();
    loadAll();
  };

  const handleDeleteAlias = async (id: string) => {
    await request.delete(`/logistics/geo-aliases/${id}`);
    message.success(tr('Deleted', '已删除'));
    loadAll();
  };

  return (
    <div className="space-y-4">
      <V4PageHeader
        title={tr('ODA Remote Areas & Region Aliases', 'ODA 偏远表与州城简码映射')}
        subtitle={tr(
          'Maintain multi-country remote postal prefixes (ODA) and province/state alias normalization rules.',
          '维护多国偏远地区邮编前缀（ODA）及州/省/城市别名规范化映射，建单自动生效。',
        )}
        extra={
          <Space>
            <Button onClick={() => setAliasOpen(true)}>{tr('Add Region Alias', '新增地区简码')}</Button>
            <Button type="primary" onClick={() => setOdaBulkOpen(true)}>{tr('Import ODA Prefixes', '批量导入 ODA 邮编')}</Button>
          </Space>
        }
      />

      <V4Card>
        <Tabs
          items={[
            {
              key: 'oda',
              label: tr(`ODA Remote Areas (${odaRows.length})`, `ODA 偏远邮编表 (${odaRows.length})`),
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  loading={loading}
                  dataSource={odaRows}
                  columns={[
                    { title: tr('Country', '国家'), dataIndex: 'countryCode', render: (v) => <Tag color="blue">{v}</Tag> },
                    { title: tr('Postal Prefix', '邮编前缀'), dataIndex: 'postalPrefix', render: (v) => <span className="font-mono font-bold">{v}</span> },
                    { title: tr('Carrier', '适用承运商'), dataIndex: 'carrierCode', render: (v) => v || tr('All Carriers', '全部承运商') },
                    { title: tr('Surcharge', '偏远附加费'), render: (_, r) => r.surchargeAmount != null ? `${r.surchargeAmount} ${r.currency}` : '—' },
                    { title: tr('Region', '地区备注'), dataIndex: 'regionName', render: (v) => v || '—' },
                    {
                      title: tr('Action', '操作'),
                      render: (_, r) => <Button size="small" danger onClick={() => handleDeleteOda(r.id)}>{tr('Delete', '删除')}</Button>,
                    },
                  ]}
                />
              ),
            },
            {
              key: 'alias',
              label: tr(`State / City Aliases (${aliasRows.length})`, `州省城市简码映射 (${aliasRows.length})`),
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  loading={loading}
                  dataSource={aliasRows}
                  columns={[
                    { title: tr('Country', '国家'), dataIndex: 'countryCode', render: (v) => <Tag color="blue">{v}</Tag> },
                    { title: tr('Raw Alias', '原始别名'), dataIndex: 'aliasName', render: (v) => <span className="font-mono">{v}</span> },
                    { title: tr('Canonical Code', '标准简码'), dataIndex: 'canonicalCode', render: (v) => <Tag color="green">{v}</Tag> },
                    { title: tr('City Hint', '关联城市'), dataIndex: 'cityName', render: (v) => v || '—' },
                    {
                      title: tr('Action', '操作'),
                      render: (_, r) => <Button size="small" danger onClick={() => handleDeleteAlias(r.id)}>{tr('Delete', '删除')}</Button>,
                    },
                  ]}
                />
              ),
            },
          ]}
        />
      </V4Card>

      <Modal
        open={odaBulkOpen}
        title={tr('Bulk Import ODA Remote Postal Prefixes', '批量导入 ODA 偏远邮编前缀')}
        onCancel={() => setOdaBulkOpen(false)}
        onOk={handleBulkOda}
      >
        <Form form={odaForm} layout="vertical" initialValues={{ countryCode: 'CA', currency: 'CAD', surchargeAmount: 18 }}>
          <div className="grid grid-cols-3 gap-3">
            <Form.Item name="countryCode" label={tr('Country ISO2', '国家二字码')} rules={[{ required: true }]}><Input maxLength={2} /></Form.Item>
            <Form.Item name="carrierCode" label={tr('Carrier (blank=all)', '承运商(空=全部)')}><Input placeholder="UPS / FEDEX" /></Form.Item>
            <Form.Item name="surchargeAmount" label={tr('Surcharge', '偏远附加费')}><InputNumber min={0} className="w-full" /></Form.Item>
          </div>
          <Form.Item name="prefixesText" label={tr('Postal Prefixes (comma or newline separated)', '邮编前缀（逗号或换行分隔）')} rules={[{ required: true }]}>
            <Input.TextArea rows={5} placeholder={'X0A, X0B, X0C\nY0A, Y1A'} className="font-mono" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={aliasOpen}
        title={tr('Upsert Province / State Alias', '维护州/省简码映射')}
        onCancel={() => setAliasOpen(false)}
        onOk={handleUpsertAlias}
      >
        <Form form={aliasForm} layout="vertical" initialValues={{ countryCode: 'US' }}>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="countryCode" label={tr('Country ISO2', '国家二字码')} rules={[{ required: true }]}><Input maxLength={2} /></Form.Item>
            <Form.Item name="canonicalCode" label={tr('Canonical Code', '目标标准简码')} rules={[{ required: true }]}><Input placeholder="CA / NY / ON" /></Form.Item>
          </div>
          <Form.Item name="aliasName" label={tr('Alias Name', '原始输入别名')} rules={[{ required: true }]}><Input placeholder="California / Calif." /></Form.Item>
          <Form.Item name="cityName" label={tr('City (optional)', '关联城市（可选）')}><Input /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default LogisticsGeoPage;
