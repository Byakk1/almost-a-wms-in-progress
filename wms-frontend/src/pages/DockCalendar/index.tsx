import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, DatePicker, Form, Input, Modal, Select, Space, Spin } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import {
  V4Card,
  V4PageHeader,
  V4StatusPill,
  IconChevronLeft,
  IconPlus,
  IconRefresh,
  IconSearch,
  type V4Tone,
} from '../../components/v4';
import { useI18n } from '../../i18n';
import { useCan } from '../../router/permissions';
import { useAuthStore } from '../../store/auth';
import request from '../../utils/request';
import { message } from '../../utils/feedback';

type EventKind = 'INBOUND' | 'OUTBOUND' | 'CYCLE_COUNT';
type AppointmentStatus = 'SCHEDULED' | 'CHECKED_IN' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';

interface DockLead {
  id: string;
  name: string;
  role: string;
  warehouseId?: string | null;
}

interface DockAppointment {
  id: string;
  appointmentNo: string;
  warehouseId: string;
  warehouse?: { id: string; code: string; name: string } | null;
  title: string;
  appointmentDate: string; // YYYY-MM-DD
  timeSlot: string;
  gate: string;
  kind: EventKind;
  status: AppointmentStatus;
  ownerUserId?: string | null;
  ownerName?: string | null;
  refType?: string | null;
  refNo?: string | null;
  remark?: string | null;
}

const KIND_TONE: Record<EventKind, V4Tone> = {
  INBOUND: 'green',
  OUTBOUND: 'primary',
  CYCLE_COUNT: 'amber',
};

const STATUS_META: Record<AppointmentStatus, { tone: V4Tone; en: string; zh: string }> = {
  SCHEDULED: { tone: 'primary', en: 'Scheduled', zh: '已预约' },
  CHECKED_IN: { tone: 'amber', en: 'Checked In', zh: '已签到' },
  IN_PROGRESS: { tone: 'chart2', en: 'In Progress', zh: '作业中' },
  COMPLETED: { tone: 'green', en: 'Completed', zh: '已完工' },
  CANCELLED: { tone: 'red', en: 'Cancelled', zh: '已取消' },
};

function initialsOf(name: string): string {
  return (name || 'OP')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
}

const DockCalendar: React.FC = () => {
  const { tr } = useI18n();
  const canWrite = useCan('dock.write');
  const canCancel = useCan('dock.cancel');
  const currentUser = useAuthStore((s) => s.userInfo);

  const [currentMonth, setCurrentMonth] = useState<Dayjs>(() => dayjs().startOf('month'));
  const [selectedDate, setSelectedDate] = useState<string>(() => dayjs().format('YYYY-MM-DD'));
  const [leadQuery, setLeadQuery] = useState('');
  const [onlyMine, setOnlyMine] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DockAppointment | null>(null);
  const [appointments, setAppointments] = useState<DockAppointment[]>([]);
  const [leads, setLeads] = useState<DockLead[]>([]);
  const [form] = Form.useForm();

  const monthKey = currentMonth.format('YYYY-MM');

  const fetchSchedule = useCallback(async () => {
    setLoading(true);
    try {
      const res: any = await request.get('/dock-appointments', {
        params: {
          month: monthKey,
          mine: onlyMine ? 'true' : undefined,
        },
      });
      const payload = res?.data;
      setAppointments(Array.isArray(payload?.appointments) ? payload.appointments : []);
      setLeads(Array.isArray(payload?.leads) ? payload.leads : []);
    } catch {
      // request interceptor surfaces errors
    } finally {
      setLoading(false);
    }
  }, [monthKey, onlyMine]);

  useEffect(() => {
    fetchSchedule();
  }, [fetchSchedule]);

  const filteredLeads = useMemo(() => {
    const q = leadQuery.trim().toLowerCase();
    if (!q) return leads;
    return leads.filter(
      (l) => l.name.toLowerCase().includes(q) || l.role.toLowerCase().includes(q),
    );
  }, [leads, leadQuery]);

  const calendarCells = useMemo(() => {
    const daysInMonth = currentMonth.daysInMonth();
    const firstWeekday = currentMonth.startOf('month').day(); // 0=Sun..6=Sat
    const cells: Array<{ iso: string | null; day: number | null }> = [];
    for (let i = 0; i < firstWeekday; i++) {
      cells.push({ iso: null, day: null });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({
        iso: currentMonth.date(d).format('YYYY-MM-DD'),
        day: d,
      });
    }
    return cells;
  }, [currentMonth]);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, DockAppointment[]>();
    for (const ev of appointments) {
      const list = map.get(ev.appointmentDate) ?? [];
      list.push(ev);
      map.set(ev.appointmentDate, list);
    }
    return map;
  }, [appointments]);

  const selectedDayEvents = useMemo(
    () => eventsByDate.get(selectedDate) ?? [],
    [eventsByDate, selectedDate],
  );

  const shiftMonth = (delta: number) => {
    const next = currentMonth.add(delta, 'month').startOf('month');
    setCurrentMonth(next);
    setSelectedDate(next.date(1).format('YYYY-MM-DD'));
  };

  const jumpToday = () => {
    const today = dayjs();
    setCurrentMonth(today.startOf('month'));
    setSelectedDate(today.format('YYYY-MM-DD'));
  };

  const openCreateModal = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({
      appointmentDate: dayjs(selectedDate),
      kind: 'INBOUND',
      timeSlot: '09:00-11:00',
      gate: 'Dock A1',
      ownerUserId: currentUser?.id,
    });
    setModalOpen(true);
  };

  const openEditModal = (ev: DockAppointment) => {
    setEditing(ev);
    form.setFieldsValue({
      title: ev.title,
      appointmentDate: dayjs(ev.appointmentDate),
      kind: ev.kind,
      timeSlot: ev.timeSlot,
      gate: ev.gate,
      ownerUserId: ev.ownerUserId ?? undefined,
      refType: ev.refType ?? undefined,
      refNo: ev.refNo ?? undefined,
      remark: ev.remark ?? undefined,
    });
    setModalOpen(true);
  };

  const handleSave = async () => {
    const values = await form.validateFields();
    const dateIso = (values.appointmentDate as Dayjs).format('YYYY-MM-DD');
    const body = {
      title: String(values.title).trim(),
      appointmentDate: dateIso,
      kind: values.kind as EventKind,
      timeSlot: String(values.timeSlot || '09:00-11:00').trim(),
      gate: String(values.gate || 'Dock A1').trim(),
      ownerUserId: values.ownerUserId || undefined,
      refType: values.refType || undefined,
      refNo: values.refNo?.trim() || undefined,
      remark: values.remark?.trim() || undefined,
    };

    setSubmitting(true);
    try {
      if (editing) {
        await request.put(`/dock-appointments/${editing.id}`, body);
        message.success(tr('Dock appointment updated', '已更新月台预约排期'));
      } else {
        await request.post('/dock-appointments', body);
        message.success(tr('Dock appointment scheduled', '已创建月台预约排期'));
      }
      setModalOpen(false);
      form.resetFields();
      const targetMonth = dayjs(dateIso).startOf('month');
      setCurrentMonth(targetMonth);
      setSelectedDate(dateIso);
      await fetchSchedule();
    } catch {
      // handled by interceptor
    } finally {
      setSubmitting(false);
    }
  };

  const handleTransition = async (ev: DockAppointment, status: AppointmentStatus) => {
    try {
      await request.post(`/dock-appointments/${ev.id}/status`, { status });
      const meta = STATUS_META[status];
      message.success(
        tr(`Status updated to ${meta.en}`, `预约 ${ev.appointmentNo} 已更新为「${meta.zh}」`),
      );
      await fetchSchedule();
    } catch {
      // handled by interceptor
    }
  };

  const weekdayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const miniWeekdays = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Dock Appointments', '码头预约日历')}
        subtitle={tr(
          'Live warehouse dock bookings for inbound arrivals, outbound dispatch & cycle counts',
          '入库月台预约、出库装车发运与库区周期盘点实时排期',
        )}
        extra={
          <Space>
            <button type="button" onClick={jumpToday} className="v4-btn-ghost">
              {tr('Today', '今天')}
            </button>
            <button
              type="button"
              onClick={fetchSchedule}
              disabled={loading}
              className="v4-btn-primary"
            >
              <IconRefresh className={loading ? 'animate-spin' : ''} />
              <span>{tr('Refresh', '刷新')}</span>
            </button>
          </Space>
        }
      />

      <div className="grid grid-cols-1 xl:grid-cols-[280px_minmax(0,1fr)] gap-5 items-start">
        {/* Left Mini Calendar + Dock Leads */}
        <V4Card className="space-y-5">
          {canWrite && (
            <button type="button" onClick={openCreateModal} className="v4-btn-primary w-full">
              <IconPlus />
              <span>{tr('Create Schedule', '新建预约排期')}</span>
            </button>
          )}

          <div>
            <div className="flex items-center justify-between mb-3">
              <button
                type="button"
                onClick={() => shiftMonth(-1)}
                aria-label={tr('Previous month', '上个月')}
                className="flex h-7 w-7 items-center justify-center rounded-lg border-0 bg-v4-elevated text-v4-muted hover:text-v4-primary cursor-pointer"
              >
                <IconChevronLeft />
              </button>
              <strong className="text-[13.5px] text-v4-heading tabular-nums">
                {currentMonth.format('YYYY-MM')}
              </strong>
              <button
                type="button"
                onClick={() => shiftMonth(1)}
                aria-label={tr('Next month', '下个月')}
                className="flex h-7 w-7 items-center justify-center rounded-lg border-0 bg-v4-elevated text-v4-muted hover:text-v4-primary cursor-pointer"
              >
                <span className="inline-flex rotate-180">
                  <IconChevronLeft />
                </span>
              </button>
            </div>
            <div className="grid grid-cols-7 gap-1 text-center">
              {miniWeekdays.map((d, i) => (
                <span key={`${d}-${i}`} className="text-[10.5px] font-semibold text-v4-muted pb-1">
                  {d}
                </span>
              ))}
              {calendarCells.map((cell, idx) => {
                if (!cell.iso || !cell.day) {
                  return <span key={`empty-${idx}`} className="h-7" />;
                }
                const active = cell.iso === selectedDate;
                const hasEvents = (eventsByDate.get(cell.iso)?.length ?? 0) > 0;
                return (
                  <button
                    key={cell.iso}
                    type="button"
                    onClick={() => setSelectedDate(cell.iso!)}
                    className="relative h-7 rounded-full border-0 text-[11.5px] font-medium transition-colors cursor-pointer tabular-nums"
                    style={{
                      backgroundColor: active ? 'var(--primary)' : 'transparent',
                      color: active ? '#FFFFFF' : 'var(--text-primary)',
                      fontWeight: active ? 700 : 500,
                    }}
                  >
                    {cell.day}
                    {hasEvents && !active && (
                      <span
                        className="absolute bottom-0.5 left-1/2 -translate-x-1/2 h-1 w-1 rounded-full"
                        style={{ backgroundColor: 'var(--primary)' }}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-3">
            <div className="text-[13px] font-bold text-v4-heading">
              {tr('Dock Leads', '月台负责人')}
            </div>
            <div className="relative">
              <IconSearch className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-v4-muted" />
              <input
                type="text"
                value={leadQuery}
                onChange={(e) => setLeadQuery(e.target.value)}
                placeholder={tr('Search dock operators...', '搜索月台调度员…')}
                className="v4-input w-full pl-10"
              />
            </div>
            <div className="max-h-[200px] overflow-y-auto space-y-2.5 pr-0.5">
              {filteredLeads.length === 0 ? (
                <div className="text-[12px] text-v4-muted py-2">
                  {tr('No staff matched', '暂无匹配人员')}
                </div>
              ) : (
                filteredLeads.map((lead) => (
                  <div key={lead.id} className="flex items-center gap-2.5">
                    <div
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[11.5px] font-bold"
                      style={{ backgroundColor: 'var(--primary-tint)', color: 'var(--primary)' }}
                    >
                      {initialsOf(lead.name)}
                    </div>
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-semibold text-v4-ink truncate">
                        {lead.name}
                      </div>
                      <div className="text-[11px] text-v4-muted truncate">{lead.role}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setOnlyMine((v) => !v)}
            className="v4-btn-ghost w-full"
            style={
              onlyMine
                ? {
                    borderColor: 'var(--primary)',
                    color: 'var(--primary)',
                    backgroundColor: 'var(--primary-tint-soft)',
                  }
                : undefined
            }
          >
            {onlyMine
              ? tr('Showing My Schedule', '仅看我的排班（已开启）')
              : tr('My Schedule', '我的排班')}
          </button>
        </V4Card>

        {/* Right Month Grid + Selected Day Details */}
        <div className="space-y-5 min-w-0">
          <V4Card
            title={tr(
              `${currentMonth.format('MMMM YYYY')} · Dock Schedule`,
              `${currentMonth.format('YYYY 年 MM 月')} · 月台作业排期`,
            )}
            subtitle={tr(
              `${appointments.length} appointment(s) in this month`,
              `本月共 ${appointments.length} 项月台预约`,
            )}
            extra={
              <div className="flex flex-wrap gap-2">
                <V4StatusPill label={tr('Inbound', '入库预约')} tone="green" />
                <V4StatusPill label={tr('Outbound', '出库装车')} tone="primary" />
                <V4StatusPill label={tr('Cycle Count', '盘点日')} tone="amber" />
              </div>
            }
          >
            <Spin spinning={loading}>
              <div className="grid grid-cols-7 gap-2.5">
                {weekdayLabels.map((w) => (
                  <div key={w} className="pb-1 text-center text-[11.5px] font-semibold text-v4-muted">
                    {w}
                  </div>
                ))}
                {calendarCells.map((cell, idx) => {
                  if (!cell.iso || !cell.day) {
                    return <div key={`pad-${idx}`} className="min-h-[88px] rounded-[16px]" />;
                  }
                  const dayEvs = eventsByDate.get(cell.iso) ?? [];
                  const isSelected = cell.iso === selectedDate;
                  return (
                    <div
                      key={cell.iso}
                      onClick={() => setSelectedDate(cell.iso!)}
                      className="min-h-[88px] rounded-[16px] p-2.5 flex flex-col gap-1.5 transition-colors cursor-pointer"
                      style={{
                        backgroundColor: isSelected ? 'var(--primary-tint)' : 'var(--bg-elevated)',
                      }}
                    >
                      <span className="tabular-nums text-[12.5px] font-bold text-v4-heading">
                        {String(cell.day).padStart(2, '0')}
                      </span>
                      {dayEvs.slice(0, 3).map((ev) => (
                        <V4StatusPill
                          key={ev.id}
                          label={`${ev.timeSlot} ${ev.title}`}
                          tone={ev.status === 'CANCELLED' ? 'neutral' : KIND_TONE[ev.kind]}
                          showDot={false}
                          className="w-full justify-start truncate text-[10.5px] py-0.5 px-2"
                        />
                      ))}
                      {dayEvs.length > 3 && (
                        <span className="text-[10px] text-v4-muted px-1">
                          +{dayEvs.length - 3} more
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </Spin>
          </V4Card>

          <V4Card
            title={tr(`Appointments on ${selectedDate}`, `${selectedDate} 月台排期明细`)}
            subtitle={tr(
              `${selectedDayEvents.length} scheduled slot(s)`,
              `当日共 ${selectedDayEvents.length} 项排期`,
            )}
          >
            {selectedDayEvents.length === 0 ? (
              <div className="py-6 text-center text-[13px] text-v4-muted">
                {tr(
                  'No dock slots booked for this date.',
                  '当日暂无月台预约，点击左侧按钮新增排期。',
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {selectedDayEvents.map((ev) => {
                  const st = STATUS_META[ev.status] ?? STATUS_META.SCHEDULED;
                  const editable =
                    canWrite && ev.status !== 'COMPLETED' && ev.status !== 'CANCELLED';
                  return (
                    <div
                      key={ev.id}
                      className="flex flex-col justify-between gap-3 rounded-[16px] p-3.5"
                      style={{ backgroundColor: 'var(--bg-elevated)' }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[11px] font-mono text-v4-muted">
                            {ev.appointmentNo} · {ev.timeSlot}
                            {ev.warehouse?.code ? ` · ${ev.warehouse.code}` : ''}
                          </div>
                          <div className="text-[13.5px] font-semibold text-v4-ink truncate mt-0.5">
                            {ev.title}
                          </div>
                          <div className="mt-0.5 text-[11.5px] text-v4-muted">
                            {ev.gate} · {ev.ownerName || tr('Unassigned', '未指定')}
                            {ev.refNo ? ` · ${ev.refNo}` : ''}
                          </div>
                        </div>
                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <V4StatusPill label={ev.kind} tone={KIND_TONE[ev.kind]} />
                          <V4StatusPill label={tr(st.en, st.zh)} tone={st.tone} />
                        </div>
                      </div>

                      {(canWrite || canCancel) &&
                        ev.status !== 'COMPLETED' &&
                        ev.status !== 'CANCELLED' && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-v4-border">
                            {canWrite && ev.status === 'SCHEDULED' && (
                              <Button
                                size="small"
                                onClick={() => handleTransition(ev, 'CHECKED_IN')}
                              >
                                {tr('Check In', '签到到台')}
                              </Button>
                            )}
                            {canWrite &&
                              (ev.status === 'SCHEDULED' || ev.status === 'CHECKED_IN') && (
                                <Button
                                  size="small"
                                  type="primary"
                                  onClick={() => handleTransition(ev, 'IN_PROGRESS')}
                                >
                                  {tr('Start', '开始作业')}
                                </Button>
                              )}
                            {canWrite &&
                              (ev.status === 'CHECKED_IN' || ev.status === 'IN_PROGRESS') && (
                                <Button
                                  size="small"
                                  type="primary"
                                  onClick={() => handleTransition(ev, 'COMPLETED')}
                                >
                                  {tr('Complete', '完工')}
                                </Button>
                              )}
                            {editable && (
                              <Button size="small" onClick={() => openEditModal(ev)}>
                                {tr('Edit', '编辑')}
                              </Button>
                            )}
                            {canCancel && (
                              <Button
                                size="small"
                                danger
                                onClick={() => handleTransition(ev, 'CANCELLED')}
                              >
                                {tr('Cancel', '取消')}
                              </Button>
                            )}
                          </div>
                        )}
                    </div>
                  );
                })}
              </div>
            )}
          </V4Card>
        </div>
      </div>

      <Modal
        open={modalOpen}
        title={
          editing
            ? tr('Edit Dock Schedule', '编辑码头预约')
            : tr('Create Dock Schedule', '新建码头预约')
        }
        onCancel={() => setModalOpen(false)}
        onOk={handleSave}
        confirmLoading={submitting}
        okText={editing ? tr('Save', '保存') : tr('Schedule', '确认预约')}
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="title"
            label={tr('Appointment Title', '预约事项')}
            rules={[{ required: true, message: tr('Please enter a title', '请输入预约标题') }]}
          >
            <Input placeholder={tr('e.g. Inbound ASN-512 Arrival', '如：入库 ASN-512 到仓')} />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item
              name="appointmentDate"
              label={tr('Date', '预约日期')}
              rules={[{ required: true, message: tr('Please pick a date', '请选择预约日期') }]}
            >
              <DatePicker className="w-full" />
            </Form.Item>
            <Form.Item name="timeSlot" label={tr('Time Slot', '作业时段')}>
              <Input placeholder="09:00-11:00" />
            </Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="kind" label={tr('Type', '作业类型')} rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'INBOUND', label: tr('Inbound', '入库预约') },
                  { value: 'OUTBOUND', label: tr('Outbound', '出库装车') },
                  { value: 'CYCLE_COUNT', label: tr('Cycle Count', '周期盘点') },
                ]}
              />
            </Form.Item>
            <Form.Item name="gate" label={tr('Dock Gate / Zone', '月台 / 库区')}>
              <Input placeholder="Dock A1" />
            </Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="ownerUserId" label={tr('Lead Operator', '负责人')}>
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                options={leads.map((l) => ({
                  value: l.id,
                  label: `${l.name} (${l.role})`,
                }))}
              />
            </Form.Item>
            <Form.Item name="refNo" label={tr('Reference Doc No.', '关联单号（可选）')}>
              <Input placeholder="IN-261210-0001 / WV-..." />
            </Form.Item>
          </div>
          <Form.Item name="remark" label={tr('Remark', '备注')}>
            <Input.TextArea rows={2} placeholder={tr('Optional notes...', '可选备注…')} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default DockCalendar;
