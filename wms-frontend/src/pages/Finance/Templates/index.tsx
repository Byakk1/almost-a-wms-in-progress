import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, Modal, Select, Space, Table, Tag } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { V4Card, V4PageHeader, V4Segmented } from '../../../components/v4';

const FinanceTemplatesPage: React.FC = () => {
  const { tr } = useI18n();
  const [tab, setTab] = useState<'zones' | 'weights'>('zones');
  const [zoneSchemes, setZoneSchemes] = useState<any[]>([]);
  const [weightTemplates, setWeightTemplates] = useState<any[]>([]);
  const [draftCards, setDraftCards] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const [zoneModalOpen, setZoneModalOpen] = useState(false);
  const [weightModalOpen, setWeightModalOpen] = useState(false);
  const [applyTarget, setApplyTarget] = useState<{ kind: 'zone' | 'weight'; item: any } | null>(null);
  const [zoneForm] = Form.useForm();
  const [weightForm] = Form.useForm();
  const [applyForm] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [z, w, rc]: any[] = await Promise.all([
        request.get('/finance-ops/zone-schemes'),
        request.get('/finance-ops/weight-templates'),
        request.get('/rate-cards', { params: { status: 'DRAFT', pageSize: 100 } }),
      ]);
      setZoneSchemes(Array.isArray(z?.data) ? z.data : []);
      setWeightTemplates(Array.isArray(w?.data) ? w.data : []);
      setDraftCards(Array.isArray(rc?.data) ? rc.data : []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreateZoneScheme = async () => {
    const v = await zoneForm.validateFields();
    const lines = String(v.rawEntries || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(/[,\t|]/).map((s) => s.trim());
        if (parts.length >= 3) return { origin: parts[0], destination: parts[1], zone: parts[2] };
        return { origin: '', destination: parts[0], zone: parts[1] || 'Z1' };
      });
    await request.post('/finance-ops/zone-schemes', {
      code: v.code,
      name: v.name,
      carrier: v.carrier,
      countryCode: v.countryCode || 'CA',
      remark: v.remark,
      entries: lines,
    });
    message.success(tr('Zone scheme created', '分区方案已创建'));
    setZoneModalOpen(false);
    zoneForm.resetFields();
    void loadAll();
  };

  const handleCreateWeightTemplate = async () => {
    const v = await weightForm.validateFields();
    const entries = String(v.rawBands || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line, idx) => {
        const [s, e] = line.split(/[-,\s]+/).map((x) => x.trim());
        return {
          rangeStart: Number(s || 0),
          rangeEnd: e && e !== '+' && e !== '∞' ? Number(e) : null,
          sortOrder: idx + 1,
        };
      });
    await request.post('/finance-ops/weight-templates', {
      code: v.code,
      name: v.name,
      chargeUnit: v.chargeUnit || 'PER_ORDER',
      remark: v.remark,
      entries,
    });
    message.success(tr('Weight band template created', '重量段模板已创建'));
    setWeightModalOpen(false);
    weightForm.resetFields();
    void loadAll();
  };

  const handleApplyToCard = async () => {
    if (!applyTarget) return;
    const v = await applyForm.validateFields();
    if (applyTarget.kind === 'zone') {
      const res: any = await request.post(
        `/finance-ops/zone-schemes/${applyTarget.item.id}/apply/${v.rateCardId}`,
      );
      message.success(
        tr(
          `Applied ${res?.data?.inserted ?? 0} zone entries to rate card`,
          `已向价卡导入 ${res?.data?.inserted ?? 0} 条分区映射`,
        ),
      );
    } else {
      const zones = String(v.zones || '')
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res: any = await request.post(
        `/finance-ops/weight-templates/${applyTarget.item.id}/apply/${v.rateCardId}`,
        { zones, defaultUnitPrice: v.defaultUnitPrice ?? 0 },
      );
      message.success(
        tr(
          `Generated ${res?.data?.inserted ?? 0} tiered items in rate card`,
          `已在价卡生成 ${res?.data?.inserted ?? 0} 条重量段明细`,
        ),
      );
    }
    setApplyTarget(null);
    applyForm.resetFields();
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Zone Schemes & Weight Templates', '分区方案与重量段模板')}
        subtitle={tr(
          'Maintain reusable postal-zone schemes and weight-band templates for rapid rate card authoring.',
          '维护跨价卡可复用的邮编分区方案与重量段阶梯模板，一键导入草稿价卡。',
        )}
        extra={
          <Space>
            <Button type="primary" onClick={() => setZoneModalOpen(true)}>
              {tr('+ New Zone Scheme', '+ 新建分区方案')}
            </Button>
            <Button onClick={() => setWeightModalOpen(true)}>
              {tr('+ New Weight Template', '+ 新建重量段模板')}
            </Button>
          </Space>
        }
      />

      <V4Card>
        <div className="mb-4">
          <V4Segmented
            value={tab}
            onChange={(val) => setTab(val as 'zones' | 'weights')}
            options={[
              { value: 'zones', label: `${tr('Zone Schemes', '分区方案')} (${zoneSchemes.length})` },
              { value: 'weights', label: `${tr('Weight Band Templates', '重量段模板')} (${weightTemplates.length})` },
            ]}
          />
        </div>

        {tab === 'zones' ? (
          <Table<any>
            rowKey="id"
            scroll={{ x: 'max-content' }}
            loading={loading}
            dataSource={zoneSchemes}
            columns={[
              { title: tr('Code', '编码'), dataIndex: 'code', width: 150, render: (v) => <Tag color="blue">{v}</Tag> },
              { title: tr('Name', '名称'), dataIndex: 'name' },
              { title: tr('Carrier', '承运商'), dataIndex: 'carrier', render: (v) => v || '—' },
              { title: tr('Country', '国家'), dataIndex: 'countryCode', width: 90 },
              {
                title: tr('Zone Rows', '分区行数'),
                render: (_, r) => r._count?.entries ?? r.entries?.length ?? 0,
                width: 110,
              },
              {
                title: tr('Actions', '操作'),
                width: 180,
                render: (_, r) => (
                  <Button
                    size="small"
                    type="link"
                    onClick={() => {
                      setApplyTarget({ kind: 'zone', item: r });
                      applyForm.resetFields();
                    }}
                  >
                    {tr('Apply to Draft Card', '导入草稿价卡')}
                  </Button>
                ),
              },
            ]}
          />
        ) : (
          <Table<any>
            rowKey="id"
            scroll={{ x: 'max-content' }}
            loading={loading}
            dataSource={weightTemplates}
            columns={[
              { title: tr('Code', '编码'), dataIndex: 'code', width: 150, render: (v) => <Tag color="purple">{v}</Tag> },
              { title: tr('Name', '名称'), dataIndex: 'name' },
              { title: tr('Charge Unit', '计费单位'), dataIndex: 'chargeUnit', width: 130 },
              {
                title: tr('Weight Bands (kg)', '重量阶梯 (kg)'),
                render: (_, r) => (
                  <div className="flex flex-wrap gap-1">
                    {(r.entries ?? []).map((e: any) => (
                      <Tag key={e.id}>
                        {Number(e.rangeStart)}–{e.rangeEnd !== null ? Number(e.rangeEnd) : '∞'}
                      </Tag>
                    ))}
                  </div>
                ),
              },
              {
                title: tr('Actions', '操作'),
                width: 180,
                render: (_, r) => (
                  <Button
                    size="small"
                    type="link"
                    onClick={() => {
                      setApplyTarget({ kind: 'weight', item: r });
                      applyForm.resetFields();
                    }}
                  >
                    {tr('Scaffold into Card', '套用到草稿价卡')}
                  </Button>
                ),
              },
            ]}
          />
        )}
      </V4Card>

      <Modal
        title={tr('New Zone Scheme', '新建分区方案')}
        open={zoneModalOpen}
        onOk={handleCreateZoneScheme}
        onCancel={() => setZoneModalOpen(false)}
      >
        <Form form={zoneForm} layout="vertical">
          <Form.Item name="code" label={tr('Scheme Code', '方案编码')} rules={[{ required: true }]}>
            <Input placeholder="e.g. CA_POST_FSA_2026" />
          </Form.Item>
          <Form.Item name="name" label={tr('Scheme Name', '方案名称')} rules={[{ required: true }]}>
            <Input placeholder="Canada Post FSA Zone Map" />
          </Form.Item>
          <Form.Item name="carrier" label={tr('Carrier', '适用承运商')}>
            <Input placeholder="Canada Post / UPS / FedEx" />
          </Form.Item>
          <Form.Item name="countryCode" label={tr('Country Code', '国家代码')} initialValue="CA">
            <Input />
          </Form.Item>
          <Form.Item
            name="rawEntries"
            label={tr('Mappings (one per line: destination,zone OR origin,destination,zone)', '分区明细（每行一条：邮编前缀,分区 或 始发地,邮编前缀,分区）')}
          >
            <Input.TextArea rows={5} placeholder={'M5V,Z1\nV6B,Z2\nT2P,Z3'} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={tr('New Weight Band Template', '新建重量段模板')}
        open={weightModalOpen}
        onOk={handleCreateWeightTemplate}
        onCancel={() => setWeightModalOpen(false)}
      >
        <Form form={weightForm} layout="vertical">
          <Form.Item name="code" label={tr('Template Code', '模板编码')} rules={[{ required: true }]}>
            <Input placeholder="e.g. PARCEL_STD_KG" />
          </Form.Item>
          <Form.Item name="name" label={tr('Template Name', '模板名称')} rules={[{ required: true }]}>
            <Input placeholder="Standard Parcel Weight Bands" />
          </Form.Item>
          <Form.Item name="chargeUnit" label={tr('Charge Unit', '计费单位')} initialValue="PER_ORDER">
            <Select
              options={[
                { value: 'PER_ORDER', label: 'PER_ORDER' },
                { value: 'PER_KG', label: 'PER_KG' },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="rawBands"
            label={tr('Weight Bands (one per line: start-end, e.g. 0-0.5, 0.5-1, 1-5, 5-+)', '重量段（每行一段，如 0-0.5、0.5-1、1-5、5-+）')}
            rules={[{ required: true }]}
          >
            <Input.TextArea rows={5} placeholder={'0-0.5\n0.5-1\n1-2\n2-5\n5-+'} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={
          applyTarget?.kind === 'zone'
            ? tr('Apply Zone Scheme to Draft Rate Card', '导入分区方案到草稿价卡')
            : tr('Scaffold Weight Bands into Draft Rate Card', '套用重量段模板到草稿价卡')
        }
        open={Boolean(applyTarget)}
        onOk={handleApplyToCard}
        onCancel={() => setApplyTarget(null)}
      >
        <Form form={applyForm} layout="vertical">
          <Form.Item name="rateCardId" label={tr('Target Draft Rate Card', '目标草稿价卡')} rules={[{ required: true }]}>
            <Select
              showSearch
              optionFilterProp="label"
              options={draftCards.map((c) => ({ value: c.id, label: `${c.name} (${c.type} · ${c.carrier || '—'})` }))}
            />
          </Form.Item>
          {applyTarget?.kind === 'weight' && (
            <>
              <Form.Item name="zones" label={tr('Zones (comma separated)', '目标分区（逗号分隔）')} rules={[{ required: true }]}>
                <Input placeholder="Z1, Z2, Z3" />
              </Form.Item>
              <Form.Item name="defaultUnitPrice" label={tr('Default Placeholder Unit Price', '初始占位单价')} initialValue={10}>
                <InputNumber min={0} step={0.5} className="w-full" />
              </Form.Item>
            </>
          )}
        </Form>
      </Modal>
    </div>
  );
};

export default FinanceTemplatesPage;
