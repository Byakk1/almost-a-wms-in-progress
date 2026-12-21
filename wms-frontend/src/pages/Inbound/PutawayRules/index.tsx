import React, { useCallback, useEffect, useState } from 'react';
import { DatePicker, Form, Input, InputNumber, Modal, Popconfirm, Select, Switch, Tag } from 'antd';
import dayjs from 'dayjs';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  IconPlus,
  IconRefresh,
  V4Card,
  V4DataTable,
  V4PageHeader,
  V4StatusPill,
  type V4Column,
} from '../../../components/v4';

interface PutawayRuleRow {
  id: string;
  warehouseId: string;
  warehouse?: { id: string; code: string; name: string };
  zone: string;
  strategy?: string;
  productCategory: string | null;
  priority: number;
  isActive: boolean;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
}

const PutawayRulesPage: React.FC = () => {
  const { tr } = useI18n();
  const [rows, setRows] = useState<PutawayRuleRow[]>([]);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<PutawayRuleRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [rulesRes, whRes]: any[] = await Promise.all([
        request.get('/putaway-rules'),
        request.get('/warehouses').catch(() => ({ data: [] })),
      ]);
      setRows(Array.isArray(rulesRes?.data) ? rulesRes.data : []);
      setWarehouses(Array.isArray(whRes?.data) ? whRes.data : []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ priority: 10, isActive: true, productCategory: '*', strategy: 'EMPTY_BY_ZONE' });
    setModalOpen(true);
  };

  const openEdit = (row: PutawayRuleRow) => {
    setEditing(row);
    form.resetFields();
    form.setFieldsValue({
      warehouseId: row.warehouseId,
      zone: row.zone,
      strategy: row.strategy ?? 'EMPTY_BY_ZONE',
      productCategory: row.productCategory ?? '*',
      priority: row.priority,
      isActive: row.isActive,
      effectiveFrom: row.effectiveFrom ? dayjs(row.effectiveFrom) : undefined,
      effectiveTo: row.effectiveTo ? dayjs(row.effectiveTo) : undefined,
    });
    setModalOpen(true);
  };

  const handleSave = async () => {
    const vals = await form.validateFields();
    setSaving(true);
    try {
      const payload = {
        warehouseId: vals.warehouseId,
        zone: vals.zone,
        strategy: vals.strategy ?? 'EMPTY_BY_ZONE',
        productCategory: vals.productCategory?.trim() || null,
        priority: vals.priority ?? 0,
        isActive: vals.isActive ?? true,
        effectiveFrom: vals.effectiveFrom ? vals.effectiveFrom.toISOString() : null,
        effectiveTo: vals.effectiveTo ? vals.effectiveTo.toISOString() : null,
      };
      if (editing) {
        await request.put(`/putaway-rules/${editing.id}`, payload);
        message.success(tr('Putaway rule updated', '上架规则已更新'));
      } else {
        await request.post('/putaway-rules', payload);
        message.success(tr('Putaway rule created', '上架规则已创建'));
      }
      setModalOpen(false);
      await loadAll();
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    await request.delete(`/putaway-rules/${id}`);
    message.success(tr('Putaway rule deleted', '上架规则已删除'));
    await loadAll();
  };

  const columns: V4Column<PutawayRuleRow>[] = [
    {
      key: 'warehouse',
      title: tr('Warehouse', '仓库'),
      width: 150,
      render: (r) => <span className="v4-mono font-semibold">{r.warehouse?.code || r.warehouseId}</span>,
    },
    {
      key: 'zone',
      title: tr('Target Zone', '目标推荐库区'),
      dataIndex: 'zone',
      width: 130,
      render: (r) => <Tag color="blue" className="v4-mono">{r.zone}</Tag>,
    },
    {
      key: 'productCategory',
      title: tr('Product Category', '商品品类 / 类型'),
      width: 150,
      render: (r) => <span className="v4-mono">{r.productCategory || tr('* (All)', '* (全部)')}</span>,
    },
    {
      key: 'priority',
      title: tr('Priority', '优先级'),
      dataIndex: 'priority',
      width: 95,
      align: 'right',
      mono: true,
    },
    {
      key: 'window',
      title: tr('Effective Window', '生效窗口'),
      width: 200,
      mono: true,
      render: (r) =>
        r.effectiveFrom || r.effectiveTo
          ? `${r.effectiveFrom ? String(r.effectiveFrom).slice(0, 10) : '—'} ~ ${r.effectiveTo ? String(r.effectiveTo).slice(0, 10) : '∞'}`
          : tr('Always', '长期有效'),
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      width: 100,
      render: (r) => (
        <V4StatusPill label={r.isActive ? tr('Active', '启用') : tr('Paused', '停用')} tone={r.isActive ? 'green' : 'neutral'} />
      ),
    },
    {
      key: 'ops',
      title: tr('Actions', '操作'),
      width: 140,
      render: (r) => (
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => openEdit(r)}
            className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-primary hover:underline cursor-pointer"
          >
            {tr('Edit', '编辑')}
          </button>
          <Popconfirm title={tr('Delete this putaway rule?', '确认删除该上架规则？')} onConfirm={() => void handleDelete(r.id)}>
            <button
              type="button"
              className="border-0 bg-transparent p-0 text-[12px] font-semibold text-v4-red hover:underline cursor-pointer"
            >
              {tr('Delete', '删除')}
            </button>
          </Popconfirm>
        </div>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      <V4PageHeader
        title={tr('Putaway Strategy Rules', '上架库区推荐规则')}
        subtitle={tr(
          'Configure priority-ordered zone routing rules integrated with bin capacity, temperature zone, and concurrent reservation locks',
          '配置按商品品类优先级匹配的目标库区，与库位容积/承重/温层校验及并发预占锁联动生效',
        )}
        extra={
          <>
            <button type="button" onClick={() => void loadAll()} className="v4-btn-ghost">
              <IconRefresh className={loading ? 'animate-spin' : ''} />
              <span>{tr('Refresh', '刷新')}</span>
            </button>
            <button type="button" onClick={openCreate} className="v4-btn-primary">
              <IconPlus size={15} />
              <span>{tr('New Rule', '新增上架规则')}</span>
            </button>
          </>
        }
      />

      <V4Card title={tr('Active & Scheduled Rules', '规则列表')}>
        <V4DataTable<PutawayRuleRow>
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          pagination={false}
        />
      </V4Card>

      <Modal
        title={editing ? tr('Edit Putaway Rule', '编辑上架规则') : tr('New Putaway Rule', '新增上架规则')}
        open={modalOpen}
        confirmLoading={saving}
        onCancel={() => setModalOpen(false)}
        onOk={() => void handleSave()}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item name="warehouseId" label={tr('Warehouse', '仓库')} rules={[{ required: true }]}>
            <Select
              disabled={Boolean(editing)}
              options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
            />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="zone" label={tr('Target Zone Code', '推荐库区代码')} rules={[{ required: true }]}>
              <Input placeholder="A / COLD-1" className="v4-mono" />
            </Form.Item>
            <Form.Item name="priority" label={tr('Priority (higher wins)', '优先级（越大越优先）')}>
              <InputNumber className="w-full" />
            </Form.Item>
          </div>
          <Form.Item name="strategy" label={tr('Putaway Strategy', '上架策略')}>
            <Select
              options={[
                { value: 'EMPTY_BY_ZONE', label: tr('Empty Bin in Zone', '按库区推荐空位') },
                { value: 'CONSOLIDATE_SAME_SKU_LOT', label: tr('Consolidate Same SKU & Lot', '同 SKU/同批次优先合库') },
                { value: 'DIRECT_TO_PICK', label: tr('Direct to Dedicated Pick Bin', '直补固定拣货位') },
              ]}
            />
          </Form.Item>
          <Form.Item name="productCategory" label={tr('Product Item Type (* = catch-all)', '匹配商品品类（* 表示兜底）')}>
            <Input placeholder="* / ELECTRONICS / COLD_CHAIN" className="v4-mono" />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="effectiveFrom" label={tr('Effective From (Optional)', '生效起（选填）')}>
              <DatePicker className="w-full" />
            </Form.Item>
            <Form.Item name="effectiveTo" label={tr('Effective To (Optional)', '生效止（选填）')}>
              <DatePicker className="w-full" />
            </Form.Item>
          </div>
          <Form.Item name="isActive" label={tr('Active', '启用')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default PutawayRulesPage;
