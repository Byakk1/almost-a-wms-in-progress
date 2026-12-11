import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, Modal, Space, Switch, Table, Tabs, Tag } from 'antd';
import { useNavigate } from 'react-router-dom';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { V4Card, V4PageHeader } from '../../../components/v4';

const MasterDataPage: React.FC = () => {
  const { tr } = useI18n();
  const navigate = useNavigate();
  const [countries, setCountries] = useState<any[]>([]);
  const [currencies, setCurrencies] = useState<any[]>([]);
  const [banks, setBanks] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const [countryOpen, setCountryOpen] = useState(false);
  const [currencyOpen, setCurrencyOpen] = useState(false);
  const [bankOpen, setBankOpen] = useState(false);
  const [countryForm] = Form.useForm();
  const [currencyForm] = Form.useForm();
  const [bankForm] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [cRes, curRes, bRes]: any[] = await Promise.all([
        request.get('/master-data/countries', { params: { includeInactive: 'true' } }),
        request.get('/master-data/currencies', { params: { includeInactive: 'true' } }),
        request.get('/master-data/bank-accounts', { params: { includeInactive: 'true' } }),
      ]);
      setCountries(Array.isArray(cRes?.data) ? cRes.data : []);
      setCurrencies(Array.isArray(curRes?.data) ? curRes.data : []);
      setBanks(Array.isArray(bRes?.data) ? bRes.data : []);
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const saveCountry = async () => {
    const v = await countryForm.validateFields();
    await request.post('/master-data/countries', v);
    message.success(tr('Country saved', '国家主数据已保存'));
    setCountryOpen(false);
    countryForm.resetFields();
    loadAll();
  };

  const saveCurrency = async () => {
    const v = await currencyForm.validateFields();
    await request.post('/master-data/currencies', v);
    message.success(tr('Currency saved', '货币汇率已保存'));
    setCurrencyOpen(false);
    currencyForm.resetFields();
    loadAll();
  };

  const saveBank = async () => {
    const v = await bankForm.validateFields();
    await request.post('/master-data/bank-accounts', v);
    message.success(tr('Bank account created', '银行收款账户已创建'));
    setBankOpen(false);
    bankForm.resetFields();
    loadAll();
  };

  return (
    <div className="space-y-4">
      <V4PageHeader
        title={tr('Global Master Data (Countries · Currencies · Banks)', '多国主数据（国家 · 货币 · 银行卡）')}
        subtitle={tr(
          'Structured ISO country postal regexes, FX exchange rates, and multi-currency SWIFT/IBAN bank accounts.',
          '管理多国 ISO 邮编正则、币种汇率以及收款银行卡（SWIFT / IBAN / Routing）；品类与费用字典请前往通用字典。',
        )}
        extra={
          <Space>
            <Button onClick={() => navigate('/settings/dictionary')}>{tr('Data Dictionary', '品类/费用字典')}</Button>
            <Button onClick={() => setCountryOpen(true)}>{tr('Add Country', '维护国家')}</Button>
            <Button onClick={() => setCurrencyOpen(true)}>{tr('Add Currency', '维护货币')}</Button>
            <Button type="primary" onClick={() => setBankOpen(true)}>{tr('Add Bank Account', '新增银行卡')}</Button>
          </Space>
        }
      />

      <V4Card>
        <Tabs
          items={[
            {
              key: 'countries',
              label: tr(`Countries (${countries.length})`, `国家管理 (${countries.length})`),
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  loading={loading}
                  dataSource={countries}
                  columns={[
                    { title: 'ISO2', dataIndex: 'code', render: (v) => <Tag color="blue">{v}</Tag> },
                    { title: 'ISO3', dataIndex: 'iso3' },
                    { title: tr('Name (ZH)', '中文名'), dataIndex: 'nameZh' },
                    { title: tr('Name (EN)', '英文名'), dataIndex: 'nameEn' },
                    { title: tr('Default Currency', '默认币种'), dataIndex: 'defaultCurrency' },
                    { title: tr('Postal Regex', '邮编校验正则'), dataIndex: 'postalRegex', render: (v) => <code className="text-[11px]">{v || '—'}</code> },
                    { title: tr('Region', '大区'), dataIndex: 'region' },
                  ]}
                />
              ),
            },
            {
              key: 'currencies',
              label: tr(`Currencies (${currencies.length})`, `货币与汇率 (${currencies.length})`),
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  loading={loading}
                  dataSource={currencies}
                  columns={[
                    { title: tr('Code', '币种'), dataIndex: 'code', render: (v, r) => <Space><span className="font-mono font-bold">{v}</span>{r.isBase && <Tag color="green">BASE</Tag>}</Space> },
                    { title: tr('Symbol', '符号'), dataIndex: 'symbol' },
                    { title: tr('Name (ZH/EN)', '名称'), render: (_, r) => `${r.nameZh} / ${r.nameEn}` },
                    { title: tr('Rate to Base', '对本位币汇率'), dataIndex: 'exchangeRateToBase', render: (v) => <span className="font-mono">{v}</span> },
                  ]}
                />
              ),
            },
            {
              key: 'banks',
              label: tr(`Bank Accounts (${banks.length})`, `银行卡管理 (${banks.length})`),
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  loading={loading}
                  dataSource={banks}
                  columns={[
                    { title: tr('Code', '账户编码'), dataIndex: 'accountCode', render: (v, r) => <Space><span className="font-mono font-bold">{v}</span>{r.isDefault && <Tag color="blue">DEFAULT</Tag>}</Space> },
                    { title: tr('Bank', '开户行'), dataIndex: 'bankName' },
                    { title: tr('Account Name', '户名'), dataIndex: 'accountName' },
                    { title: tr('Account No', '账号'), dataIndex: 'accountNo', render: (v) => <span className="font-mono">{v}</span> },
                    { title: tr('Currency / Country', '币种/国家'), render: (_, r) => `${r.currencyCode} / ${r.countryCode}` },
                    { title: 'SWIFT / IBAN', render: (_, r) => [r.swiftCode, r.iban, r.routingNo].filter(Boolean).join(' · ') || '—' },
                  ]}
                />
              ),
            },
          ]}
        />
      </V4Card>

      <Modal open={countryOpen} title={tr('Upsert Country', '新增/更新国家')} onCancel={() => setCountryOpen(false)} onOk={saveCountry}>
        <Form form={countryForm} layout="vertical" initialValues={{ defaultCurrency: 'USD', region: 'NA' }}>
          <div className="grid grid-cols-3 gap-2">
            <Form.Item name="code" label="ISO2" rules={[{ required: true, len: 2 }]}><Input maxLength={2} /></Form.Item>
            <Form.Item name="iso3" label="ISO3"><Input maxLength={3} /></Form.Item>
            <Form.Item name="defaultCurrency" label={tr('Currency', '默认币种')}><Input maxLength={3} /></Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="nameZh" label={tr('Name (ZH)', '中文名')} rules={[{ required: true }]}><Input /></Form.Item>
            <Form.Item name="nameEn" label={tr('Name (EN)', '英文名')} rules={[{ required: true }]}><Input /></Form.Item>
          </div>
          <Form.Item name="postalRegex" label={tr('Postal Regex', '邮编正则')}><Input className="font-mono" /></Form.Item>
        </Form>
      </Modal>

      <Modal open={currencyOpen} title={tr('Upsert Currency', '新增/更新货币')} onCancel={() => setCurrencyOpen(false)} onOk={saveCurrency}>
        <Form form={currencyForm} layout="vertical" initialValues={{ symbol: '$', exchangeRateToBase: 1, isBase: false }}>
          <div className="grid grid-cols-3 gap-2">
            <Form.Item name="code" label="ISO3" rules={[{ required: true, len: 3 }]}><Input maxLength={3} /></Form.Item>
            <Form.Item name="symbol" label={tr('Symbol', '符号')}><Input maxLength={8} /></Form.Item>
            <Form.Item name="exchangeRateToBase" label={tr('FX Rate', '汇率')} rules={[{ required: true }]}><InputNumber min={0.000001} step={0.01} className="w-full" /></Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="nameZh" label={tr('Name (ZH)', '中文名')} rules={[{ required: true }]}><Input /></Form.Item>
            <Form.Item name="nameEn" label={tr('Name (EN)', '英文名')} rules={[{ required: true }]}><Input /></Form.Item>
          </div>
          <Form.Item name="isBase" label={tr('Set as Base Currency', '设为本位币')} valuePropName="checked"><Switch /></Form.Item>
        </Form>
      </Modal>

      <Modal open={bankOpen} title={tr('Add Bank Account', '新增收款银行卡')} onCancel={() => setBankOpen(false)} onOk={saveBank}>
        <Form form={bankForm} layout="vertical" initialValues={{ currencyCode: 'CAD', countryCode: 'CA', isDefault: false }}>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="accountCode" label={tr('Account Code', '账户编码')} rules={[{ required: true }]}><Input placeholder="RBC-CAD-01" /></Form.Item>
            <Form.Item name="bankName" label={tr('Bank Name', '开户银行')} rules={[{ required: true }]}><Input /></Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="accountName" label={tr('Account Holder', '账户名称')} rules={[{ required: true }]}><Input /></Form.Item>
            <Form.Item name="accountNo" label={tr('Account No', '银行账号')} rules={[{ required: true }]}><Input /></Form.Item>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <Form.Item name="currencyCode" label={tr('Currency', '币种')}><Input maxLength={3} /></Form.Item>
            <Form.Item name="countryCode" label={tr('Country', '国家')}><Input maxLength={2} /></Form.Item>
            <Form.Item name="swiftCode" label="SWIFT / BIC"><Input /></Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="iban" label="IBAN"><Input /></Form.Item>
            <Form.Item name="routingNo" label="Routing / Transit"><Input /></Form.Item>
          </div>
          <Form.Item name="isDefault" label={tr('Default for Currency', '设为该币种默认账户')} valuePropName="checked"><Switch /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default MasterDataPage;
