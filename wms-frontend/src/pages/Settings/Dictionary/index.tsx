import React, { useCallback, useEffect, useState } from 'react';
import { Form, Input, InputNumber, Modal, Select, Switch } from 'antd';
import request from '../../../utils/request';
import { message, modal } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  IconPlus,
  V4Card,
  V4DataTable,
  V4FilterBar,
  V4PageHeader,
  V4StatusPill,
  type V4Column,
} from '../../../components/v4';

interface DictItem {
  id: string;
  category: string;
  code: string;
  label: string;
  labelEn?: string | null;
  sortOrder: number;
  isActive: boolean;
  parentCode?: string | null;
  extra?: string | null;
}

const DictionaryManage: React.FC = () => {
  const { tr } = useI18n();
  const [categories, setCategories] = useState<string[]>([]);
  const [category, setCategory] = useState<string>();
  const [rows, setRows] = useState<DictItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DictItem | null>(null);
  const [form] = Form.useForm();

  useEffect(() => {
    request
      .get('/dictionaries/categories')
      .then((res: any) => {
        const list: string[] = (res?.data ?? [])
          .map((c: any) => (typeof c === 'string' ? c : c?.category))
          .filter(Boolean);
        setCategories(list);
        setCategory((prev) => prev ?? list[0]);
      })
      .catch(() => {});
  }, []);

  const fetchList = useCallback(async (cat = category) => {
    if (!cat) {
      setRows([]);
      return;
    }
    setLoading(true);
    try {
      const res: any = await request.get(`/dictionaries/by-category/${cat}`);
      setRows(res?.data ?? []);
    } catch {
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [category]);

  useEffect(() => {
    void fetchList(category);
  }, [category, fetchList]);

  const openCreate = () => {
    setEditing(null);
    setModalOpen(true);
  };

  const openEdit = (row: DictItem) => {
    setEditing(row);
    setModalOpen(true);
  };

  // Prefill once the modal's form has actually mounted.
  const onModalOpenChange = (open: boolean) => {
    if (!open) return;
    if (editing) {
      form.setFieldsValue(editing);
    } else {
      form.resetFields();
      form.setFieldsValue({ category, sortOrder: 0, isActive: true });
    }
  };

  const submit = async () => {
    const values = await form.validateFields();
    try {
      if (editing) {
        // category / code are the unique key — send only mutable fields.
        await request.put(`/dictionaries/${editing.id}`, {
          label: values.label,
          labelEn: values.labelEn,
          sortOrder: values.sortOrder,
          parentCode: values.parentCode,
          isActive: values.isActive,
        });
      } else {
        await request.post('/dictionaries', {
          category: values.category,
          code: values.code,
          label: values.label,
          labelEn: values.labelEn,
          sortOrder: values.sortOrder,
          parentCode: values.parentCode,
        });
      }
      message.success(tr('Saved successfully', '保存成功'));
      setModalOpen(false);
      if (!categories.includes(values.category)) {
        setCategories((c) => [...c, values.category]);
      }
      void fetchList(values.category === category ? category : category);
    } catch {
      // form validation error or request interceptor surfaces it
    }
  };

  const remove = async (row: DictItem) => {
    try {
      await request.delete(`/dictionaries/${row.id}`);
      message.success(tr('Deleted', '已删除'));
      void fetchList();
    } catch {
      // interceptor surfaces error
    }
  };

  const confirmRemove = (row: DictItem) => {
    modal.confirm({
      title: tr('Delete dictionary entry?', '确认删除该字典项？'),
      content: `${row.code} — ${row.label}`,
      okText: tr('Delete', '确认'),
      cancelText: tr('Cancel', '取消'),
      okButtonProps: { danger: true },
      onOk: () => remove(row),
    });
  };

  const columns: V4Column<DictItem>[] = [
    { key: 'code', title: tr('Code', '编码'), dataIndex: 'code', width: 185, mono: true },
    { key: 'label', title: tr('Label', '名称'), dataIndex: 'label', width: 210 },
    {
      key: 'labelEn',
      title: tr('English Label', '英文'),
      render: (r) => r.labelEn || '—',
    },
    { key: 'sortOrder', title: tr('Sort', '排序'), dataIndex: 'sortOrder', width: 85, mono: true },
    {
      key: 'parentCode',
      title: tr('Parent Code', '父级'),
      width: 145,
      mono: true,
      render: (r) => r.parentCode || '—',
    },
    {
      key: 'isActive',
      title: tr('Status', '状态'),
      width: 105,
      render: (r) => (
        <V4StatusPill
          label={r.isActive ? tr('Active', '启用') : tr('Inactive', '停用')}
          tone={r.isActive ? 'green' : 'neutral'}
        />
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Data Dictionary', '数据字典')}
        subtitle={tr(
          'Maintain system enumerations (exception types, units, currencies, etc.)',
          '维护系统枚举字典（异常类型、单位、币种等）',
        )}
        extra={
          <button
            type="button"
            disabled={!category}
            onClick={openCreate}
            className="v4-btn-primary"
          >
            <IconPlus />
            <span>{tr('New Entry', '新建字典项')}</span>
          </button>
        }
      />

      <V4Card
        title={tr('Dictionary Entries', '字典明细')}
        subtitle={
          category
            ? tr(`Category: ${category} (${rows.length} entries)`, `当前分类：${category}（共 ${rows.length} 项）`)
            : undefined
        }
      >
        <V4FilterBar
          className="mb-4"
          loading={loading}
          onRefresh={() => void fetchList()}
          filters={
            <div className="flex items-center gap-2.5">
              <span className="text-[12.5px] font-semibold text-v4-muted">
                {tr('Category', '字典分类')}
              </span>
              <Select
                placeholder={tr('Select category', '选择分类')}
                style={{ width: 260 }}
                value={category}
                onChange={setCategory}
                showSearch
                options={categories.map((c) => ({ value: c, label: c }))}
              />
            </div>
          }
        />

        <V4DataTable<DictItem>
          columns={columns}
          dataSource={rows}
          rowKey="id"
          loading={loading}
          pagination={false}
          rowActions={(row) => [
            {
              key: 'edit',
              label: tr('Edit', '编辑'),
              onClick: () => openEdit(row),
            },
            {
              key: 'del',
              label: tr('Delete', '删除'),
              danger: true,
              onClick: () => confirmRemove(row),
            },
          ]}
        />
      </V4Card>

      <Modal
        title={editing ? tr('Edit Dictionary Entry', '编辑字典项') : tr('New Dictionary Entry', '新建字典项')}
        open={modalOpen}
        onOk={submit}
        onCancel={() => setModalOpen(false)}
        afterOpenChange={onModalOpenChange}
        destroyOnHidden
        okText={tr('Save', '保存')}
        cancelText={tr('Cancel', '取消')}
      >
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item
            name="category"
            label={tr('Category', '分类')}
            rules={[{ required: true, message: tr('Please enter category', '请输入分类') }]}
          >
            <Input disabled={!!editing} placeholder={tr('e.g. EXCEPTION_TYPE', '如 EXCEPTION_TYPE')} />
          </Form.Item>
          <Form.Item
            name="code"
            label={tr('Code', '编码')}
            rules={[{ required: true, message: tr('Please enter code', '请输入编码') }]}
          >
            <Input disabled={!!editing} placeholder={tr('e.g. DAMAGE', '如 DAMAGE')} />
          </Form.Item>
          <Form.Item
            name="label"
            label={tr('Label', '名称')}
            rules={[{ required: true, message: tr('Please enter label', '请输入名称') }]}
          >
            <Input placeholder={tr('e.g. Cargo Damage', '如 货物破损')} />
          </Form.Item>
          <Form.Item name="labelEn" label={tr('English Label', '英文名称')}>
            <Input placeholder="Damage" />
          </Form.Item>
          <Form.Item name="sortOrder" label={tr('Sort Order', '排序')}>
            <InputNumber min={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="parentCode" label={tr('Parent Code', '父级编码')}>
            <Input placeholder={tr('Optional', '可选')} />
          </Form.Item>
          {editing && (
            <Form.Item name="isActive" label={tr('Active', '启用')} valuePropName="checked">
              <Switch />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </div>
  );
};

export default DictionaryManage;
