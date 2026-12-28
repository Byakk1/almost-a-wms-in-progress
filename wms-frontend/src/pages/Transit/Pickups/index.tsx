import React, { useCallback, useEffect, useState } from 'react';
import { Button, DatePicker, Form, Input, InputNumber, Modal, Select, Space, Table, Tag } from 'antd';
import dayjs from 'dayjs';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { formatCustomerLabel } from '../../../utils/customerLabel';
import { V4Card, V4PageHeader } from '../../../components/v4';

interface PickupRow {
  id: string;
  pickupNo: string;
  contactName: string;
  contactPhone: string;
  pickupAddress: string;
  scheduledDate: string;
  timeSlot?: string | null;
  expectedBoxes: number;
  driverName?: string | null;
  vehicleNo?: string | null;
  status: string;
  transitOrderId?: string | null;
  customer?: { code: string; name: string };
}

const PickupsPage: React.FC = () => {
  const { tr } = useI18n();
  const [rows, setRows] = useState<PickupRow[]>([]);
  const [customers, setCustomers] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [scheduleTarget, setScheduleTarget] = useState<PickupRow | null>(null);
  const [createForm] = Form.useForm();
  const [scheduleForm] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [pRes, cRes]: any[] = await Promise.all([
        request.get('/transit-ops/pickups'),
        request.get('/customers', { params: { pageSize: 200 } }),
      ]);
      setRows(Array.isArray(pRes?.data) ? pRes.data : []);
      setCustomers(Array.isArray(cRes?.data) ? cRes.data : []);
    } catch {
      // interceptor handles errors
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleCreate = async () => {
    const v = await createForm.validateFields();
    await request.post('/transit-ops/pickups', {
      ...v,
      scheduledDate: v.scheduledDate.format('YYYY-MM-DD'),
    });
    message.success(tr('Pickup appointment created', '揽收预约单已创建'));
    setCreateOpen(false);
    createForm.resetFields();
    loadAll();
  };

  const handleSchedule = async () => {
    if (!scheduleTarget) return;
    const v = await scheduleForm.validateFields();
    await request.post(`/transit-ops/pickups/${scheduleTarget.id}/schedule`, v);
    message.success(tr('Driver scheduled', '已派车调度'));
    setScheduleTarget(null);
    scheduleForm.resetFields();
    loadAll();
  };

  const runAction = async (id: string, endpoint: string, okMsg: string) => {
    await request.post(`/transit-ops/pickups/${id}/${endpoint}`);
    message.success(okMsg);
    loadAll();
  };

  return (
    <div className="space-y-4">
      <V4PageHeader
        title={tr('Pickup Management', '上门揽收管理')}
        subtitle={tr(
          'Schedule door-to-warehouse pickups and convert collected freight directly into Transit Orders.',
          '管理客户预约上门提货单、派车调度、提货确认并一键转化为中转入库单。',
        )}
        extra={
          <Button type="primary" onClick={() => setCreateOpen(true)}>
            {tr('New Pickup Order', '新建揽收预约')}
          </Button>
        }
      />

      <V4Card>
        <Table
          rowKey="id"
          size="small"
          loading={loading}
          dataSource={rows}
          columns={[
            { title: tr('Pickup No', '揽收单号'), dataIndex: 'pickupNo', render: (v) => <span className="font-mono font-bold">{v}</span> },
            { title: tr('Customer', '客户'), render: (_, r) => r.customer ? `${r.customer.code} · ${r.customer.name}` : '—' },
            { title: tr('Date / Slot', '预约日期'), render: (_, r) => `${r.scheduledDate?.slice(0, 10)} ${r.timeSlot || ''}` },
            { title: tr('Contact & Address', '提货联系与地址'), render: (_, r) => `${r.contactName} (${r.contactPhone}) · ${r.pickupAddress}` },
            { title: tr('Boxes', '箱数'), dataIndex: 'expectedBoxes', width: 70 },
            { title: tr('Driver / Vehicle', '司机 / 车牌'), render: (_, r) => r.driverName ? `${r.driverName} (${r.vehicleNo})` : '—' },
            {
              title: tr('Status', '状态'),
              dataIndex: 'status',
              render: (v: string) => (
                <Tag color={v === 'CONVERTED' ? 'green' : v === 'CANCELLED' ? 'default' : v === 'PICKED_UP' ? 'purple' : 'blue'}>
                  {v}
                </Tag>
              ),
            },
            {
              title: tr('Actions', '操作'),
              render: (_, r) => (
                <Space size="small">
                  {r.status === 'REQUESTED' && (
                    <Button size="small" onClick={() => setScheduleTarget(r)}>
                      {tr('Dispatch Driver', '派车')}
                    </Button>
                  )}
                  {r.status === 'SCHEDULED' && (
                    <Button size="small" type="primary" onClick={() => runAction(r.id, 'pick-up', tr('Marked picked up', '已确认提货'))}>
                      {tr('Picked Up', '确认提货')}
                    </Button>
                  )}
                  {r.status === 'PICKED_UP' && (
                    <Button size="small" type="primary" onClick={() => runAction(r.id, 'convert-transit', tr('Converted to Transit Order', '已转化为中转单'))}>
                      {tr('Convert to Transit', '转中转单')}
                    </Button>
                  )}
                  {['REQUESTED', 'SCHEDULED'].includes(r.status) && (
                    <Button size="small" danger onClick={() => runAction(r.id, 'cancel', tr('Pickup cancelled', '已取消揽收'))}>
                      {tr('Cancel', '取消')}
                    </Button>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </V4Card>

      <Modal
        open={createOpen}
        title={tr('New Pickup Appointment', '新建上门揽收预约')}
        onCancel={() => setCreateOpen(false)}
        onOk={handleCreate}
      >
        <Form form={createForm} layout="vertical" initialValues={{ scheduledDate: dayjs(), expectedBoxes: 5, timeSlot: '09:00-12:00' }}>
          <Form.Item name="customerId" label={tr('Customer', '客户')} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={customers.map((c) => ({ value: c.id, label: formatCustomerLabel(c) }))} />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="contactName" label={tr('Contact', '联系人')} rules={[{ required: true }]}><Input /></Form.Item>
            <Form.Item name="contactPhone" label={tr('Phone', '联系电话')} rules={[{ required: true }]}><Input /></Form.Item>
          </div>
          <Form.Item name="pickupAddress" label={tr('Pickup Address', '提货地址')} rules={[{ required: true }]}><Input /></Form.Item>
          <div className="grid grid-cols-3 gap-2">
            <Form.Item name="scheduledDate" label={tr('Date', '日期')} rules={[{ required: true }]}><DatePicker className="w-full" /></Form.Item>
            <Form.Item name="timeSlot" label={tr('Time Slot', '时段')}><Input /></Form.Item>
            <Form.Item name="expectedBoxes" label={tr('Boxes', '预计箱数')}><InputNumber min={1} className="w-full" /></Form.Item>
          </div>
        </Form>
      </Modal>

      <Modal
        open={!!scheduleTarget}
        title={tr(`Dispatch Driver — ${scheduleTarget?.pickupNo ?? ''}`, `派车调度 — ${scheduleTarget?.pickupNo ?? ''}`)}
        onCancel={() => setScheduleTarget(null)}
        onOk={handleSchedule}
      >
        <Form form={scheduleForm} layout="vertical">
          <Form.Item name="driverName" label={tr('Driver Name', '司机姓名')} rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="vehicleNo" label={tr('Vehicle Plate', '车牌号')} rules={[{ required: true }]}><Input placeholder="ON-TRK-882" /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default PickupsPage;
