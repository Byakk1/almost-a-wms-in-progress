import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, Modal, Select, Table, Tag } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { V4Card, V4PageHeader } from '../../../components/v4';

const DepartmentsPage: React.FC = () => {
  const { tr } = useI18n();
  const [departments, setDepartments] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [assignDept, setAssignDept] = useState<any | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | undefined>(undefined);
  const [form] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [d, u]: any[] = await Promise.all([
        request.get('/departments'),
        request.get('/users', { params: { pageSize: 200 } }).catch(() => ({ data: [] })),
      ]);
      setDepartments(Array.isArray(d?.data) ? d.data : []);
      setUsers(Array.isArray(u?.data) ? u.data : []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreate = async () => {
    const v = await form.validateFields();
    await request.post('/departments', v);
    message.success(tr('Department created', '部门已创建'));
    setModalOpen(false);
    form.resetFields();
    void loadAll();
  };

  const handleAssignUser = async () => {
    if (!assignDept || !selectedUserId) return;
    await request.post(`/departments/${assignDept.id}/assign-user`, { userId: selectedUserId });
    message.success(tr('User assigned to department', '员工已分配至该部门'));
    setAssignDept(null);
    setSelectedUserId(undefined);
    void loadAll();
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Departments & Organization', '部门管理与组织架构')}
        subtitle={tr(
          'Organize staff into departments and link sales/CS owners to power "My Customers" scoping.',
          '维护组织部门树与负责人，联动客户归属部门与“我的客户”数据视图。',
        )}
        extra={
          <Button type="primary" onClick={() => setModalOpen(true)}>
            {tr('+ New Department', '+ 新建部门')}
          </Button>
        }
      />

      <V4Card>
        <Table<any>
          rowKey="id"
          loading={loading}
          dataSource={departments}
          columns={[
            { title: tr('Code', '部门编码'), dataIndex: 'code', width: 130, render: (v) => <Tag color="blue">{v}</Tag> },
            { title: tr('Department Name', '部门名称'), dataIndex: 'name' },
            { title: tr('Parent Dept', '上级部门'), render: (_, r) => r.parent?.name || '—' },
            { title: tr('Manager', '负责人'), render: (_, r) => r.manager?.name || '—' },
            { title: tr('Members', '成员数'), width: 95, render: (_, r) => r._count?.members ?? 0 },
            { title: tr('Customers', '归属客户数'), width: 110, render: (_, r) => r._count?.customers ?? 0 },
            { title: tr('Status', '状态'), width: 95, render: (_, r) => <Tag color={r.isActive ? 'green' : 'default'}>{r.isActive ? 'ACTIVE' : 'INACTIVE'}</Tag> },
            {
              title: tr('Actions', '操作'),
              width: 140,
              render: (_, r) => (
                <Button size="small" type="link" onClick={() => setAssignDept(r)}>
                  {tr('Assign Staff', '分配员工')}
                </Button>
              ),
            },
          ]}
        />
      </V4Card>

      <Modal title={tr('Create Department', '新建部门')} open={modalOpen} onOk={handleCreate} onCancel={() => setModalOpen(false)}>
        <Form form={form} layout="vertical">
          <Form.Item name="code" label={tr('Department Code', '部门编码')} rules={[{ required: true }]}>
            <Input placeholder="SALES_NA" />
          </Form.Item>
          <Form.Item name="name" label={tr('Department Name', '部门名称')} rules={[{ required: true }]}>
            <Input placeholder={tr('North America Sales', '北美销售部')} />
          </Form.Item>
          <Form.Item name="parentId" label={tr('Parent Department', '上级部门')}>
            <Select allowClear options={departments.map((d) => ({ value: d.id, label: `${d.code} · ${d.name}` }))} />
          </Form.Item>
          <Form.Item name="managerId" label={tr('Department Manager', '负责人')}>
            <Select allowClear showSearch optionFilterProp="label" options={users.map((u) => ({ value: u.id, label: `${u.name} (${u.email})` }))} />
          </Form.Item>
          <Form.Item name="sortOrder" label={tr('Sort Order', '排序')} initialValue={10}>
            <InputNumber className="w-full" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={tr(`Assign Staff to ${assignDept?.name ?? ''}`, `分配员工至 ${assignDept?.name ?? ''}`)}
        open={Boolean(assignDept)}
        onOk={handleAssignUser}
        onCancel={() => setAssignDept(null)}
      >
        <Select
          showSearch
          optionFilterProp="label"
          className="w-full"
          value={selectedUserId}
          onChange={setSelectedUserId}
          placeholder={tr('Select user', '选择员工账号')}
          options={users.map((u) => ({ value: u.id, label: `${u.name} (${u.email}) · ${u.role}` }))}
        />
      </Modal>
    </div>
  );
};

export default DepartmentsPage;
