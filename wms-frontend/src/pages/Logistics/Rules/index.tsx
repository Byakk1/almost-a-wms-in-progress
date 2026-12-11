import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Form, Input, InputNumber, Modal, Select, Space, Switch, Table, Tag } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { V4Card, V4PageHeader } from '../../../components/v4';

interface RuleRow {
  id: string;
  code: string;
  name: string;
  priority: number;
  ruleType: string;
  action: string;
  conditions: Record<string, any>;
  targetCarrier?: string | null;
  targetServiceName?: string | null;
  blockReason?: string | null;
  isActive: boolean;
}

const LogisticsRulesPage: React.FC = () => {
  const { tr } = useI18n();
  const [rules, setRules] = useState<RuleRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm();
  const [testForm] = Form.useForm();
  const [evalResult, setEvalResult] = useState<any>(null);
  const [testing, setTesting] = useState(false);

  const loadRules = useCallback(async () => {
    setLoading(true);
    try {
      const res: any = await request.get('/logistics/rules', { params: { includeInactive: 'true' } });
      setRules(Array.isArray(res?.data) ? res.data : []);
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRules();
  }, [loadRules]);

  const handleCreate = async () => {
    const v = await form.validateFields();
    const conditions: Record<string, unknown> = {};
    if (v.countryCodes?.trim()) {
      conditions.countryCodes = v.countryCodes.split(',').map((s: string) => s.trim().toUpperCase()).filter(Boolean);
    }
    if (v.postalPrefixes?.trim()) {
      conditions.postalPrefixes = v.postalPrefixes.split(',').map((s: string) => s.trim().toUpperCase()).filter(Boolean);
    }
    if (v.minWeightKg != null) conditions.minWeightKg = v.minWeightKg;
    if (v.maxWeightKg != null) conditions.maxWeightKg = v.maxWeightKg;
    if (v.maxLengthCm != null) conditions.maxLengthCm = v.maxLengthCm;
    if (v.batteryRequired) conditions.batteryRequired = true;
    if (v.hazardousOnly) conditions.hazardousOnly = true;
    if (v.odaOnly) conditions.odaOnly = true;

    await request.post('/logistics/rules', {
      code: v.code,
      name: v.name,
      priority: v.priority ?? 100,
      ruleType: v.ruleType,
      action: v.action,
      conditions,
      targetCarrier: v.targetCarrier || undefined,
      targetServiceName: v.targetServiceName || undefined,
      blockReason: v.blockReason || undefined,
    });
    message.success(tr('Logistics rule created', '物流规则已创建'));
    setModalOpen(false);
    form.resetFields();
    loadRules();
  };

  const toggleActive = async (row: RuleRow, isActive: boolean) => {
    await request.put(`/logistics/rules/${row.id}`, { isActive });
    message.success(tr('Rule status updated', '规则启停状态已更新'));
    loadRules();
  };

  const handleEvaluate = async () => {
    const v = await testForm.validateFields();
    setTesting(true);
    try {
      const res: any = await request.post('/logistics/evaluate', v);
      setEvalResult(res?.data ?? null);
    } catch {
      // handled by interceptor
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-4">
      <V4PageHeader
        title={tr('Routing Rules & Address Validation', '路由规则与地址校验')}
        subtitle={tr(
          'Configure automatic carrier routing, battery/oversize/ODA blocking rules, and test address validation live.',
          '配置自动分单、带电/超长/偏远拦截规则，并在下方实时试算地址规范化、ODA 判定与规则命中结果。',
        )}
        extra={
          <Button type="primary" onClick={() => setModalOpen(true)}>
            {tr('New Rule', '新建物流规则')}
          </Button>
        }
      />

      <V4Card>
        <Table
          rowKey="id"
          size="small"
          loading={loading}
          dataSource={rules}
          columns={[
            { title: tr('Priority', '优先级'), dataIndex: 'priority', width: 76 },
            { title: tr('Code', '编码'), dataIndex: 'code', render: (v) => <span className="font-mono font-semibold">{v}</span> },
            { title: tr('Name', '规则名称'), dataIndex: 'name' },
            {
              title: tr('Action', '动作'),
              dataIndex: 'action',
              render: (v: string) => (
                <Tag color={v === 'BLOCK' ? 'red' : v === 'FLAG_WARNING' ? 'orange' : 'blue'}>{v}</Tag>
              ),
            },
            {
              title: tr('Conditions', '触发条件'),
              render: (_, r) => <code className="text-[11px]">{JSON.stringify(r.conditions)}</code>,
            },
            {
              title: tr('Target / Reason', '目标渠道 / 原因'),
              render: (_, r) =>
                r.action === 'ASSIGN_PRODUCT'
                  ? `${r.targetCarrier || '—'} / ${r.targetServiceName || '—'}`
                  : r.blockReason || '—',
            },
            {
              title: tr('Active', '启用'),
              render: (_, r) => <Switch checked={r.isActive} onChange={(c) => toggleActive(r, c)} />,
            },
          ]}
        />
      </V4Card>

      <V4Card title={tr('Address Validation & Rule Simulator', '在线地址校验与规则试算沙盒')}>
        <Form form={testForm} layout="vertical" initialValues={{ country: 'CA', province: 'Ontario', postalCode: 'M5V 2T6', weightKg: 1.5 }}>
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
            <Form.Item name="country" label={tr('Country', '国家')}><Input placeholder="CA / US" /></Form.Item>
            <Form.Item name="province" label={tr('Province / State', '省 / 州')}><Input placeholder="Ontario / California" /></Form.Item>
            <Form.Item name="postalCode" label={tr('Postal Code', '邮编')}><Input placeholder="M5V 2T6" /></Form.Item>
            <Form.Item name="weightKg" label={tr('Weight (kg)', '重量(kg)')}><InputNumber min={0} step={0.1} className="w-full" /></Form.Item>
            <Form.Item name="hasBattery" label={tr('Battery', '带电')} valuePropName="checked"><Switch /></Form.Item>
            <Form.Item name="isHazardous" label={tr('Hazmat', '危险品')} valuePropName="checked"><Switch /></Form.Item>
          </div>
          <Button type="primary" loading={testing} onClick={handleEvaluate}>
            {tr('Run Validation & Routing Check', '执行校验与规则试算')}
          </Button>
        </Form>

        {evalResult && (
          <div className="mt-4 space-y-2">
            <Alert
              type={evalResult.blocked ? 'error' : evalResult.addressCheckStatus === 'WARNING' ? 'warning' : 'success'}
              showIcon
              message={`${tr('Result', '校验结果')}: ${evalResult.addressCheckStatus} | ${tr('Normalized', '规范化')}: ${evalResult.normalizedCountry || '?'} / ${evalResult.normalizedProvince || '?'} | ODA: ${evalResult.isOdaRemote ? `YES (${evalResult.odaMatchedPrefix})` : 'NO'}`}
              description={
                <div className="space-y-1 text-[12px]">
                  {evalResult.recommendedCarrier && (
                    <div>
                      <strong>{tr('Recommended Channel', '自动推荐渠道')}:</strong> {evalResult.recommendedCarrier} / {evalResult.recommendedServiceName || '—'}
                    </div>
                  )}
                  {evalResult.blocked && (
                    <div className="text-red-600 font-semibold">
                      {tr('Blocked', '阻断原因')}: {evalResult.blockReason}
                    </div>
                  )}
                  {evalResult.addressIssues?.length > 0 && (
                    <div>{tr('Notes', '提示')}: {evalResult.addressIssues.join(' ; ')}</div>
                  )}
                </div>
              }
            />
          </div>
        )}
      </V4Card>

      <Modal
        open={modalOpen}
        title={tr('New Logistics Routing / Blocking Rule', '新建物流特殊规则')}
        width={640}
        onCancel={() => setModalOpen(false)}
        onOk={handleCreate}
      >
        <Form form={form} layout="vertical" initialValues={{ priority: 100, ruleType: 'ROUTING', action: 'ASSIGN_PRODUCT' }}>
          <div className="grid grid-cols-3 gap-3">
            <Form.Item name="code" label={tr('Rule Code', '规则编码')} rules={[{ required: true }]}><Input placeholder="RULE-CA-BAT" /></Form.Item>
            <Form.Item name="priority" label={tr('Priority', '优先级(小优先)')}><InputNumber min={1} className="w-full" /></Form.Item>
            <Form.Item name="action" label={tr('Action', '命中动作')}>
              <Select options={[
                { value: 'ASSIGN_PRODUCT', label: tr('Assign Carrier/Service', '自动分派渠道') },
                { value: 'FLAG_WARNING', label: tr('Flag Warning', '仅打标预警') },
                { value: 'BLOCK', label: tr('Block Order Creation', '阻断建单 (400)') },
              ]} />
            </Form.Item>
          </div>
          <Form.Item name="name" label={tr('Rule Name', '规则名称')} rules={[{ required: true }]}><Input /></Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="countryCodes" label={tr('Countries (comma)', '适用国家 (逗号分隔)')}><Input placeholder="CA,US" /></Form.Item>
            <Form.Item name="postalPrefixes" label={tr('Postal Prefixes (comma)', '邮编前缀 (逗号分隔)')}><Input placeholder="X0A,Y1A" /></Form.Item>
            <Form.Item name="minWeightKg" label={tr('Min Weight (kg)', '最小重量(kg)')}><InputNumber min={0} className="w-full" /></Form.Item>
            <Form.Item name="maxWeightKg" label={tr('Max Weight (kg)', '最大重量(kg)')}><InputNumber min={0} className="w-full" /></Form.Item>
          </div>
          <Space size="large" className="mb-3">
            <Form.Item name="batteryRequired" label={tr('Battery Only', '仅带电商品')} valuePropName="checked"><Switch /></Form.Item>
            <Form.Item name="hazardousOnly" label={tr('Hazmat Only', '仅危险品')} valuePropName="checked"><Switch /></Form.Item>
            <Form.Item name="odaOnly" label={tr('ODA Only', '仅ODA偏远')} valuePropName="checked"><Switch /></Form.Item>
          </Space>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="targetCarrier" label={tr('Target Carrier', '自动分派承运商')}><Input placeholder="Canada Post" /></Form.Item>
            <Form.Item name="targetServiceName" label={tr('Target Service', '自动分派服务名')}><Input placeholder="Expedited Parcel" /></Form.Item>
          </div>
          <Form.Item name="blockReason" label={tr('Block / Warning Message', '拦截或预警提示文案')}><Input /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default LogisticsRulesPage;
