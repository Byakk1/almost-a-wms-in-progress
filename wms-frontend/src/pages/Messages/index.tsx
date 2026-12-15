import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Form, Input, Modal, Select, Spin } from 'antd';
import dayjs from 'dayjs';
import {
  V4Card,
  V4PageHeader,
  V4StatusPill,
  IconPlus,
  IconRefresh,
  IconSearch,
} from '../../components/v4';
import { useI18n } from '../../i18n';
import { useAuthStore } from '../../store/auth';
import { useCan } from '../../router/permissions';
import request from '../../utils/request';
import { message } from '../../utils/feedback';

type ThreadCategory = 'PERSONAL' | 'TEAMS' | 'DISPATCH';

interface TeamMessageRow {
  id: string;
  threadId: string;
  senderId?: string | null;
  senderName: string;
  content: string;
  createdAt: string;
}

interface ThreadSummary {
  id: string;
  warehouseId?: string | null;
  warehouse?: { id: string; code: string; name: string } | null;
  title: string;
  category: ThreadCategory;
  refType?: string | null;
  refNo?: string | null;
  lastMessageAt: string;
  lastMessagePreview?: string | null;
  messageCount: number;
  unreadCount: number;
}

interface ThreadDetail extends ThreadSummary {
  messages: TeamMessageRow[];
}

function initialsOf(title: string): string {
  return (title || 'CH')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
}

function notifyLayoutMessagesUpdated() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('cherry-wms:messages-updated'));
  }
}

const TeamMessages: React.FC = () => {
  const { tr } = useI18n();
  const canWrite = useCan('messages.write');
  const currentUser = useAuthStore((s) => s.userInfo);

  const [tab, setTab] = useState<'ALL' | ThreadCategory>('ALL');
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState('');
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeDetail, setActiveDetail] = useState<ThreadDetail | null>(null);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [sending, setSending] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form] = Form.useForm();

  const fetchThreads = useCallback(async () => {
    setLoadingThreads(true);
    try {
      const res: any = await request.get('/messages/threads', {
        params: {
          category: tab === 'ALL' ? undefined : tab,
          q: query.trim() || undefined,
        },
      });
      const rows: ThreadSummary[] = Array.isArray(res?.data) ? res.data : [];
      setThreads(rows);
      setActiveId((prev) => {
        if (prev && rows.some((r) => r.id === prev)) return prev;
        return rows[0]?.id ?? null;
      });
    } catch {
      // handled by request interceptor
    } finally {
      setLoadingThreads(false);
    }
  }, [tab, query]);

  const loadThreadDetail = useCallback(async (id: string) => {
    setLoadingDetail(true);
    try {
      const res: any = await request.get(`/messages/threads/${id}`);
      const detail = (res?.data ?? null) as ThreadDetail | null;
      setActiveDetail(detail);
      if (detail && detail.unreadCount > 0) {
        await request.post(`/messages/threads/${id}/read`);
        setThreads((prev) => prev.map((t) => (t.id === id ? { ...t, unreadCount: 0 } : t)));
        notifyLayoutMessagesUpdated();
      }
    } catch {
      // handled by request interceptor
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    fetchThreads();
  }, [fetchThreads]);

  useEffect(() => {
    if (activeId) {
      loadThreadDetail(activeId);
    } else {
      setActiveDetail(null);
    }
  }, [activeId, loadThreadDetail]);

  const totalUnread = useMemo(
    () => threads.reduce((acc, t) => acc + (t.unreadCount || 0), 0),
    [threads],
  );

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const content = draft.trim();
    if (!content || !activeId || sending) return;
    setSending(true);
    try {
      await request.post(`/messages/threads/${activeId}/messages`, { content });
      setDraft('');
      await Promise.all([loadThreadDetail(activeId), fetchThreads()]);
      notifyLayoutMessagesUpdated();
    } catch {
      // handled by interceptor
    } finally {
      setSending(false);
    }
  };

  const handleCreateThread = async () => {
    const values = await form.validateFields();
    setCreating(true);
    try {
      const res: any = await request.post('/messages/threads', {
        title: String(values.title).trim(),
        category: values.category as ThreadCategory,
        refNo: values.refNo?.trim() || undefined,
        initialMessage: values.initialMessage?.trim() || undefined,
      });
      const created = res?.data;
      message.success(tr('Conversation created', '已新建团队会话'));
      setCreateOpen(false);
      form.resetFields();
      await fetchThreads();
      if (created?.id) setActiveId(created.id);
      notifyLayoutMessagesUpdated();
    } catch {
      // handled by interceptor
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Team & Dispatch Chat', '团队与调度消息')}
        subtitle={tr(
          'Live warehouse dispatch coordination with dock leads, QC teams & operations',
          '与月台调度、复核小组及仓内团队实时沟通单据与异常',
        )}
        badge={
          totalUnread > 0 ? (
            <V4StatusPill label={tr(`${totalUnread} unread`, `${totalUnread} 条未读`)} tone="red" />
          ) : undefined
        }
        extra={
          <div className="flex items-center gap-2">
            {canWrite && (
              <button
                type="button"
                onClick={() => {
                  form.resetFields();
                  form.setFieldsValue({ category: 'DISPATCH' });
                  setCreateOpen(true);
                }}
                className="v4-btn-primary"
              >
                <IconPlus />
                <span>{tr('New Thread', '新建会话')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={fetchThreads}
              disabled={loadingThreads}
              className="v4-btn-ghost"
            >
              <IconRefresh className={loadingThreads ? 'animate-spin' : ''} />
              <span>{tr('Refresh', '刷新')}</span>
            </button>
          </div>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-[330px_minmax(0,1fr)] gap-5 min-h-[540px]">
        {/* Left Thread List */}
        <V4Card className="flex flex-col">
          <div className="relative">
            <IconSearch className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-v4-muted" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tr('Search threads or order no...', '搜索会话或关联单号…')}
              className="v4-input w-full pl-10"
            />
          </div>

          <div className="my-3.5 flex gap-4 border-b border-v4-border">
            {(
              [
                ['ALL', tr('All', '全部')],
                ['DISPATCH', tr('Dispatch', '调度')],
                ['TEAMS', tr('Teams', '小组')],
                ['PERSONAL', tr('Direct', '联系人')],
              ] as const
            ).map(([key, label]) => {
              const active = tab === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  className="border-0 border-b-2 bg-transparent pb-2 text-[12.5px] font-semibold transition-colors cursor-pointer"
                  style={{
                    borderBottomColor: active ? 'var(--primary)' : 'transparent',
                    color: active ? 'var(--primary)' : 'var(--text-secondary)',
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <Spin spinning={loadingThreads}>
            <div className="flex-1 space-y-1.5 overflow-y-auto max-h-[460px]">
              {threads.length === 0 ? (
                <div className="py-10 text-center text-[12.5px] text-v4-muted">
                  {tr(
                    'No conversations yet. Create a thread to start.',
                    '暂无会话，点击右上角「新建会话」发起沟通。',
                  )}
                </div>
              ) : (
                threads.map((t) => {
                  const active = t.id === activeId;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setActiveId(t.id)}
                      className="flex w-full items-center gap-3 rounded-[16px] border-0 p-3 text-left transition-colors cursor-pointer"
                      style={{
                        backgroundColor: active ? 'var(--primary-tint)' : 'transparent',
                      }}
                    >
                      <div
                        className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[12.5px] font-bold"
                        style={{ backgroundColor: 'var(--primary-tint)', color: 'var(--primary)' }}
                      >
                        {initialsOf(t.title)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[13px] font-semibold text-v4-ink">
                            {t.title}
                          </span>
                          <span className="shrink-0 text-[10.5px] text-v4-muted tabular-nums">
                            {dayjs(t.lastMessageAt).format('MM-DD HH:mm')}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center justify-between gap-2">
                          <span className="truncate text-[11.5px] text-v4-muted">
                            {t.lastMessagePreview ||
                              (t.refNo ? `${tr('Ref', '单号')}: ${t.refNo}` : tr('No messages yet', '暂无消息'))}
                          </span>
                          {t.unreadCount > 0 && (
                            <span
                              className="tabular-nums inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 text-[10.5px] font-bold"
                              style={{
                                backgroundColor: 'var(--status-red-bg)',
                                color: 'var(--status-red)',
                              }}
                            >
                              {t.unreadCount}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </Spin>
        </V4Card>

        {/* Right Chat Pane */}
        <V4Card className="flex flex-col justify-between">
          {!activeDetail ? (
            <div className="flex flex-1 items-center justify-center py-20 text-[13px] text-v4-muted">
              {loadingDetail
                ? tr('Loading conversation...', '加载会话中…')
                : tr('Select or create a conversation thread', '请选择或新建一个团队会话')}
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between border-b border-v4-border pb-3.5">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[13px] font-bold"
                    style={{ backgroundColor: 'var(--primary-tint)', color: 'var(--primary)' }}
                  >
                    {initialsOf(activeDetail.title)}
                  </div>
                  <div className="min-w-0">
                    <div className="text-[14px] font-bold text-v4-heading truncate">
                      {activeDetail.title}
                    </div>
                    <div className="text-[11.5px] text-v4-muted flex items-center gap-2">
                      <span>{activeDetail.category}</span>
                      {activeDetail.warehouse?.code && <span>· {activeDetail.warehouse.code}</span>}
                      {activeDetail.refNo && <span>· {activeDetail.refNo}</span>}
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex-1 space-y-3.5 overflow-y-auto py-4 max-h-[380px]">
                {activeDetail.messages.length === 0 ? (
                  <div className="py-8 text-center text-[12.5px] text-v4-muted">
                    {tr('No messages yet. Say hello below.', '还没有消息，在下方发送第一条调度指令。')}
                  </div>
                ) : (
                  activeDetail.messages.map((msg) => {
                    const isOut = Boolean(currentUser?.id && msg.senderId === currentUser.id);
                    return (
                      <div
                        key={msg.id}
                        className={`flex ${isOut ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          className="max-w-[74%] rounded-[18px] px-4 py-3 text-[13px] leading-relaxed"
                          style={{
                            backgroundColor: isOut ? 'var(--primary)' : 'var(--bg-elevated)',
                            color: isOut ? '#FFFFFF' : 'var(--text-primary)',
                            borderBottomRightRadius: isOut ? 6 : 18,
                            borderBottomLeftRadius: isOut ? 18 : 6,
                          }}
                        >
                          {!isOut && (
                            <div className="text-[11px] font-semibold opacity-75 mb-0.5">
                              {msg.senderName}
                            </div>
                          )}
                          <div className="whitespace-pre-wrap break-words">{msg.content}</div>
                          <span className="mt-1 block text-[10.5px] opacity-70 tabular-nums">
                            {dayjs(msg.createdAt).format('MM-DD HH:mm')}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {canWrite && (
                <form
                  onSubmit={handleSend}
                  className="flex items-center gap-2.5 border-t border-v4-border pt-3.5"
                >
                  <input
                    type="text"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder={tr(
                      'Type dispatch update or paste order number...',
                      '输入调度指令或粘贴单号…',
                    )}
                    className="v4-input flex-1"
                    disabled={sending}
                  />
                  <button type="submit" disabled={sending || !draft.trim()} className="v4-btn-primary px-5">
                    {tr('Send', '发送')}
                  </button>
                </form>
              )}
            </>
          )}
        </V4Card>
      </div>

      <Modal
        open={createOpen}
        title={tr('New Team Conversation', '新建团队调度会话')}
        onCancel={() => setCreateOpen(false)}
        onOk={handleCreateThread}
        confirmLoading={creating}
        okText={tr('Create', '创建')}
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="title"
            label={tr('Thread Title', '会话主题')}
            rules={[{ required: true, message: tr('Please enter a title', '请输入会话主题') }]}
          >
            <Input placeholder={tr('e.g. Bay A2 Inbound Coordination', '如：A2月台收货调度')} />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="category" label={tr('Category', '分类')} rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'DISPATCH', label: tr('Dispatch', '调度协调') },
                  { value: 'TEAMS', label: tr('Teams', '作业小组') },
                  { value: 'PERSONAL', label: tr('Direct', '联系人') },
                ]}
              />
            </Form.Item>
            <Form.Item name="refNo" label={tr('Reference Doc No.', '关联单号（可选）')}>
              <Input placeholder="IN-... / OUT-... / EXC-..." />
            </Form.Item>
          </div>
          <Form.Item name="initialMessage" label={tr('First Message', '首条消息（可选）')}>
            <Input.TextArea rows={3} placeholder={tr('Enter initial dispatch note...', '输入首条说明…')} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default TeamMessages;
