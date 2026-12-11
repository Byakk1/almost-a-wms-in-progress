import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, Modal, Select, Space, Switch, Table, Tag } from 'antd';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import { V4Card, V4PageHeader, V4Segmented } from '../../components/v4';

const AnnouncementsPage: React.FC = () => {
  const { tr } = useI18n();
  const [tab, setTab] = useState<'manage' | 'feed'>('manage');
  const [rows, setRows] = useState<any[]>([]);
  const [feed, setFeed] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [listRes, feedRes]: any[] = await Promise.all([
        request.get('/announcements').catch(() => ({ data: [] })),
        request.get('/announcements/feed').catch(() => ({ data: { items: [] } })),
      ]);
      setRows(Array.isArray(listRes?.data) ? listRes.data : []);
      setFeed(Array.isArray(feedRes?.data?.items) ? feedRes.data.items : []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreate = async () => {
    const v = await form.validateFields();
    await request.post('/announcements', v);
    message.success(tr('Announcement saved', '公告已保存'));
    setModalOpen(false);
    form.resetFields();
    void loadAll();
  };

  const handlePublish = async (id: string) => {
    await request.post(`/announcements/${id}/publish`);
    message.success(tr('Announcement published', '公告已发布'));
    void loadAll();
  };

  const handleArchive = async (id: string) => {
    await request.post(`/announcements/${id}/archive`);
    message.success(tr('Announcement archived', '公告已归档'));
    void loadAll();
  };

  const handleMarkRead = async (id: string) => {
    await request.post(`/announcements/${id}/read`);
    void loadAll();
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Announcements & System Notices', '公告栏与系统通知')}
        subtitle={tr(
          'Broadcast operational bulletins, billing notices, and maintenance alerts to warehouse staff and customer portals.',
          '面向内部员工或客户自助门户定向发布仓库运营通知、账期提醒与系统维护公告。',
        )}
        extra={
          <Button type="primary" onClick={() => setModalOpen(true)}>
            {tr('+ Publish Announcement', '+ 新建公告')}
          </Button>
        }
      />

      <V4Card>
        <div className="mb-4">
          <V4Segmented
            value={tab}
            onChange={(v) => setTab(v as 'manage' | 'feed')}
            options={[
              { value: 'manage', label: `${tr('Announcement Management', '公告管理')} (${rows.length})` },
              { value: 'feed', label: `${tr('My Staff Feed', '我的已发公告')} (${feed.length})` },
            ]}
          />
        </div>

        {tab === 'manage' ? (
          <Table<any>
            rowKey="id"
            loading={loading}
            dataSource={rows}
            columns={[
              {
                title: tr('Title', '标题'),
                dataIndex: 'title',
                render: (v, r) => (
                  <span>
                    {r.isPinned && <Tag color="red">{tr('PIN', '置顶')}</Tag>}
                    <strong>{v}</strong>
                  </span>
                ),
              },
              { title: tr('Category', '分类'), dataIndex: 'category', width: 125, render: (v) => <Tag>{v}</Tag> },
              {
                title: tr('Audience', '受众'),
                dataIndex: 'audience',
                width: 110,
                render: (v) => <Tag color={v === 'PORTAL' ? 'green' : v === 'STAFF' ? 'blue' : 'purple'}>{v}</Tag>,
              },
              { title: tr('Priority', '级别'), dataIndex: 'priority', width: 105 },
              {
                title: tr('Status', '状态'),
                dataIndex: 'status',
                width: 110,
                render: (v) => <Tag color={v === 'PUBLISHED' ? 'green' : v === 'ARCHIVED' ? 'default' : 'gold'}>{v}</Tag>,
              },
              { title: tr('Reads', '已读数'), width: 90, render: (_, r) => r._count?.reads ?? 0 },
              {
                title: tr('Actions', '操作'),
                width: 150,
                render: (_, r) => (
                  <Space>
                    {r.status !== 'PUBLISHED' && (
                      <Button size="small" type="link" onClick={() => void handlePublish(r.id)}>
                        {tr('Publish', '发布')}
                      </Button>
                    )}
                    {r.status !== 'ARCHIVED' && (
                      <Button size="small" danger type="link" onClick={() => void handleArchive(r.id)}>
                        {tr('Archive', '归档')}
                      </Button>
                    )}
                  </Space>
                ),
              },
            ]}
          />
        ) : (
          <div className="space-y-3">
            {feed.length === 0 && <div className="py-8 text-center text-v4-muted">{tr('No active announcements', '暂无有效公告')}</div>}
            {feed.map((item) => (
              <div
                key={item.id}
                className="flex items-start justify-between rounded-xl border border-slate-200 p-4 dark:border-slate-700"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    {item.isPinned && <Tag color="red">{tr('PINNED', '置顶')}</Tag>}
                    <Tag color="blue">{item.category}</Tag>
                    <strong className="text-base">{item.title}</strong>
                    {!item.isRead && <Tag color="gold">{tr('UNREAD', '未读')}</Tag>}
                  </div>
                  <p className="m-0 whitespace-pre-wrap text-sm text-v4-muted">{item.content}</p>
                </div>
                {!item.isRead && (
                  <Button size="small" onClick={() => void handleMarkRead(item.id)}>
                    {tr('Mark Read', '标记已读')}
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </V4Card>

      <Modal title={tr('Create Announcement', '新建公告')} open={modalOpen} onOk={handleCreate} onCancel={() => setModalOpen(false)}>
        <Form form={form} layout="vertical">
          <Form.Item name="title" label={tr('Title', '公告标题')} rules={[{ required: true }]}>
            <Input placeholder="Holiday Carrier Cutoff Schedule" />
          </Form.Item>
          <Form.Item name="content" label={tr('Content', '公告正文')} rules={[{ required: true }]}>
            <Input.TextArea rows={4} />
          </Form.Item>
          <Space className="w-full">
            <Form.Item name="category" label={tr('Category', '分类')} initialValue="OPERATIONS">
              <Select
                style={{ width: 150 }}
                options={[
                  { value: 'SYSTEM', label: 'SYSTEM' },
                  { value: 'OPERATIONS', label: 'OPERATIONS' },
                  { value: 'BILLING', label: 'BILLING' },
                  { value: 'MAINTENANCE', label: 'MAINTENANCE' },
                ]}
              />
            </Form.Item>
            <Form.Item name="audience" label={tr('Target Audience', '可见受众')} initialValue="ALL">
              <Select
                style={{ width: 140 }}
                options={[
                  { value: 'ALL', label: tr('All Users', '全员+客户') },
                  { value: 'STAFF', label: tr('Staff Only', '仅内部员工') },
                  { value: 'PORTAL', label: tr('Portal Only', '仅客户门户') },
                ]}
              />
            </Form.Item>
            <Form.Item name="priority" label={tr('Priority', '优先级')} initialValue="NORMAL">
              <Select
                style={{ width: 130 }}
                options={[
                  { value: 'NORMAL', label: 'NORMAL' },
                  { value: 'IMPORTANT', label: 'IMPORTANT' },
                  { value: 'URGENT', label: 'URGENT' },
                ]}
              />
            </Form.Item>
          </Space>
          <Space>
            <Form.Item name="isPinned" label={tr('Pin Top', '置顶')} valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name="publishNow" label={tr('Publish Immediately', '立即发布')} valuePropName="checked" initialValue={true}>
              <Switch />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
    </div>
  );
};

export default AnnouncementsPage;
