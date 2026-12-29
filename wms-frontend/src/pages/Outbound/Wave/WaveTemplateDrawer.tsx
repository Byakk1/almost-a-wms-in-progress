import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
} from 'antd';
import { PlayCircleOutlined, PlusOutlined } from '@ant-design/icons';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';

interface WaveTemplateRow {
  id: string;
  warehouseId: string;
  warehouse?: { id: string; code: string; name: string };
  name: string;
  strategy: 'PICK_AND_PASS' | 'BATCH_SOW';
  carrier?: string | null;
  orderShape?: string | null;
  platformChannel?: string | null;
  maxOrders: number;
  cutoffHoursAhead?: number | null;
  scheduleCron: string;
  isActive: boolean;
  lastRunAt?: string | null;
}

interface Props {
  open: boolean;
  onClose: () => void;
  warehouses: Array<{ id: string; code: string; name: string }>;
  onWaveCreated: () => void;
}

const CRON_PRESETS = [
  { value: '0 10,14 * * *', en: 'Daily 10:00 & 14:00 (0 10,14 * * *)', zh: '每天 10:00 & 14:00 (0 10,14 * * *)' },
  { value: '0 9,13,17 * * *', en: '3x Daily 09:00 / 13:00 / 17:00', zh: '每天三次 09:00 / 13:00 / 17:00' },
  { value: '30 9,13 * * 1-5', en: 'Weekdays 09:30 & 13:30', zh: '工作日 09:30 & 13:30' },
  { value: '0 */2 * * *', en: 'Every 2 Hours (0 */2 * * *)', zh: '每 2 小时整点 (0 */2 * * *)' },
];

const WaveTemplateDrawer: React.FC<Props> = ({ open, onClose, warehouses, onWaveCreated }) => {
  const { tr } = useI18n();
  const [rows, setRows] = useState<WaveTemplateRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<WaveTemplateRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    try {
      const res: any = await request.get('/waves/templates');
      setRows(Array.isArray(res?.data) ? res.data : []);
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void loadTemplates();
  }, [open, loadTemplates]);

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({
      warehouseId: warehouses[0]?.id,
      strategy: 'PICK_AND_PASS',
      orderShape: 'ALL',
      maxOrders: 50,
      scheduleCron: '0 10,14 * * *',
      isActive: true,
    });
    setModalOpen(true);
  };

  const openEdit = (row: WaveTemplateRow) => {
    setEditing(row);
    form.setFieldsValue({
      warehouseId: row.warehouseId,
      name: row.name,
      strategy: row.strategy,
      carrier: row.carrier ?? undefined,
      orderShape: row.orderShape ?? 'ALL',
      platformChannel: row.platformChannel ?? undefined,
      maxOrders: row.maxOrders,
      cutoffHoursAhead: row.cutoffHoursAhead ?? undefined,
      scheduleCron: row.scheduleCron,
      isActive: row.isActive,
    });
    setModalOpen(true);
  };

  const handleSave = async () => {
    const vals = await form.validateFields();
    setSaving(true);
    try {
      if (editing) {
        await request.patch(`/waves/templates/${editing.id}`, vals);
        message.success(tr('Wave template updated', '自动组波模板已更新'));
      } else {
        await request.post('/waves/templates', vals);
        message.success(tr('Wave template created', '自动组波模板已创建'));
      }
      setModalOpen(false);
      await loadTemplates();
    } catch {
      // handled by interceptor
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (row: WaveTemplateRow, checked: boolean) => {
    try {
      await request.patch(`/waves/templates/${row.id}`, { isActive: checked });
      setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, isActive: checked } : r)));
    } catch {
      // handled by interceptor
    }
  };

  const handleRunNow = async (row: WaveTemplateRow) => {
    setRunningId(row.id);
    try {
      const res: any = await request.post(`/waves/templates/${row.id}/run`, {});
      const data = res?.data;
      if (data?.createdWave?.waveNo) {
        message.success(
          tr(
            `Created wave ${data.createdWave.waveNo} (${data.matchedOrders} orders)`,
            `已触发生成波次 ${data.createdWave.waveNo}（共 ${data.matchedOrders} 单）`,
          ),
        );
        onWaveCreated();
      } else {
        message.info(
          tr('Template executed: 0 eligible allocated orders matched', '模板已执行：当前无符合条件的已分配订单'),
        );
      }
      await loadTemplates();
    } catch {
      // handled by interceptor
    } finally {
      setRunningId(null);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await request.delete(`/waves/templates/${id}`);
      message.success(tr('Wave template deleted', '模板已删除'));
      await loadTemplates();
    } catch {
      // handled by interceptor
    }
  };

  return (
    <>
      <Drawer
        title={tr('Scheduled Wave Templates (Cron Auto-Dispatch)', '定时自动组波模板')}
        width={860}
        open={open}
        onClose={onClose}
        extra={
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            {tr('New Template', '新建模板')}
          </Button>
        }
      >
        <div className="mb-3 text-[12.5px] text-v4-muted">
          {tr(
            'Active templates are evaluated every 10 minutes in the warehouse local timezone against their 5-field Cron schedule.',
            '启用中的模板每 10 分钟按仓库本地时区校验 5 段 Cron 表达式，到点自动攒单组波并防重。',
          )}
        </div>
        <Table<WaveTemplateRow>
          rowKey="id"
          size="small"
          loading={loading}
          dataSource={rows}
          pagination={false}
          columns={[
            {
              title: tr('Template', '模板名称'),
              render: (_, r) => (
                <div>
                  <div className="font-semibold text-v4-heading">{r.name}</div>
                  <div className="text-[11px] text-v4-muted">
                    {r.warehouse ? `${r.warehouse.code} · ${r.warehouse.name}` : r.warehouseId}
                  </div>
                </div>
              ),
            },
            {
              title: tr('Strategy / Shape', '策略 / 单型'),
              render: (_, r) => (
                <Space size={4} wrap>
                  <Tag color={r.strategy === 'BATCH_SOW' ? 'purple' : 'blue'}>
                    {r.strategy === 'BATCH_SOW' ? tr('Batch Sow', '播种') : tr('Pick & Pass', '摘果')}
                  </Tag>
                  <Tag>{r.orderShape || 'ALL'}</Tag>
                  {r.platformChannel && <Tag color="geekblue">{r.platformChannel}</Tag>}
                  {r.carrier && <Tag color="cyan">{r.carrier}</Tag>}
                </Space>
              ),
            },
            {
              title: tr('Cron / Cutoff', '定时 Cron / 截单'),
              render: (_, r) => (
                <div className="v4-mono text-[12px]">
                  <div>{r.scheduleCron}</div>
                  <div className="text-[11px] text-v4-muted">
                    {tr(`Max ${r.maxOrders}`, `上限 ${r.maxOrders} 单`)}
                    {r.cutoffHoursAhead ? ` · SLA ≤ ${r.cutoffHoursAhead}h` : ''}
                  </div>
                </div>
              ),
            },
            {
              title: tr('Last Run', '最近执行'),
              dataIndex: 'lastRunAt',
              width: 140,
              render: (v?: string | null) => (
                <span className="v4-mono text-[11.5px] text-v4-muted">
                  {v ? v.replace('T', ' ').slice(0, 16) : '—'}
                </span>
              ),
            },
            {
              title: tr('Active', '启用'),
              width: 70,
              render: (_, r) => (
                <Switch
                  size="small"
                  checked={r.isActive}
                  onChange={(checked) => handleToggleActive(r, checked)}
                />
              ),
            },
            {
              title: tr('Actions', '操作'),
              width: 170,
              render: (_, r) => (
                <Space size={6}>
                  <Button
                    type="link"
                    size="small"
                    icon={<PlayCircleOutlined />}
                    loading={runningId === r.id}
                    onClick={() => handleRunNow(r)}
                  >
                    {tr('Run', '试跑')}
                  </Button>
                  <Button type="link" size="small" onClick={() => openEdit(r)}>
                    {tr('Edit', '编辑')}
                  </Button>
                  <Popconfirm
                    title={tr('Delete this template?', '确认删除该模板？')}
                    onConfirm={() => handleDelete(r.id)}
                  >
                    <Button type="link" size="small" danger>
                      {tr('Delete', '删除')}
                    </Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Drawer>

      <Modal
        title={editing ? tr('Edit Wave Template', '编辑定时波次模板') : tr('New Wave Template', '新建定时波次模板')}
        open={modalOpen}
        confirmLoading={saving}
        onCancel={() => setModalOpen(false)}
        onOk={handleSave}
        width={560}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <div className="grid grid-cols-2 gap-3">
            <Form.Item
              name="warehouseId"
              label={tr('Warehouse', '所属仓库')}
              rules={[{ required: true }]}
            >
              <Select
                disabled={Boolean(editing)}
                options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
              />
            </Form.Item>
            <Form.Item
              name="name"
              label={tr('Template Name', '模板名称')}
              rules={[{ required: true }]}
            >
              <Input placeholder={tr('e.g. LA 10AM Temu Single-SKU', '如：美西 10 点 Temu 单品波')} />
            </Form.Item>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Form.Item name="strategy" label={tr('Strategy', '波次策略')}>
              <Select
                options={[
                  { value: 'PICK_AND_PASS', label: tr('Pick & Pass', '摘果') },
                  { value: 'BATCH_SOW', label: tr('Batch Sow', '播种') },
                ]}
              />
            </Form.Item>
            <Form.Item name="orderShape" label={tr('Order Shape', '单型筛选')}>
              <Select
                options={[
                  { value: 'ALL', label: tr('All Orders', '全部订单') },
                  { value: 'SINGLE_ITEM', label: tr('Single-Item (1 pc)', '一单一件爆品') },
                  { value: 'MULTI_ITEM', label: tr('Multi-Item', '一单多件') },
                ]}
              />
            </Form.Item>
            <Form.Item name="maxOrders" label={tr('Max Orders', '单波上限')}>
              <InputNumber min={1} max={500} precision={0} className="w-full" />
            </Form.Item>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Form.Item name="platformChannel" label={tr('Platform Channel', '半托管渠道')}>
              <Select
                allowClear
                placeholder={tr('Any channel', '不限渠道')}
                options={[
                  { value: 'TEMU_SEMI', label: 'TEMU_SEMI' },
                  { value: 'TIKTOK_SEMI', label: 'TIKTOK_SEMI' },
                  { value: 'SHEIN_SEMI', label: 'SHEIN_SEMI' },
                  { value: 'AMAZON_FBM', label: 'AMAZON_FBM' },
                  { value: 'SHOPIFY', label: 'SHOPIFY' },
                ]}
              />
            </Form.Item>
            <Form.Item name="carrier" label={tr('Carrier (Optional)', '承运商（选填）')}>
              <Input placeholder="UPS / USPS" />
            </Form.Item>
            <Form.Item name="cutoffHoursAhead" label={tr('SLA Window (Hours)', '截单前 N 小时')}>
              <InputNumber min={1} max={168} precision={0} className="w-full" placeholder="12" />
            </Form.Item>
          </div>
          <Form.Item
            name="scheduleCron"
            label={tr('Cron Schedule (5-field, Warehouse TZ)', 'Cron 调度表达式（5 段，仓库本地时区）')}
            rules={[{ required: true }]}
            extra={
              <Space size={[4, 4]} wrap className="mt-1">
                {CRON_PRESETS.map((p) => (
                  <Tag
                    key={p.value}
                    className="cursor-pointer"
                    onClick={() => form.setFieldValue('scheduleCron', p.value)}
                  >
                    {tr(p.en, p.zh)}
                  </Tag>
                ))}
              </Space>
            }
          >
            <Input className="v4-mono" placeholder="0 10,14 * * *" />
          </Form.Item>
          <Form.Item name="isActive" label={tr('Enable Auto-Dispatch', '启用定时调度')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
};

export default WaveTemplateDrawer;
