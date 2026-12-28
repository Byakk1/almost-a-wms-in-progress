import React, { useCallback, useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, Modal, Select, Space, Table, Tabs, Tag } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { formatCustomerLabel } from '../../../utils/customerLabel';
import { V4Card, V4PageHeader } from '../../../components/v4';

const FbaTransfersPage: React.FC = () => {
  const { tr } = useI18n();
  const [transfers, setTransfers] = useState<any[]>([]);
  const [exceptions, setExceptions] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [fcs, setFcs] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [exTarget, setExTarget] = useState<any>(null);
  const [createForm] = Form.useForm();
  const [exForm] = Form.useForm();

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [tRes, eRes, cRes, fcRes]: any[] = await Promise.all([
        request.get('/fba/transfers'),
        request.get('/fba/transfers/exceptions'),
        request.get('/customers', { params: { pageSize: 200 } }),
        request.get('/fba/fc-addresses'),
      ]);
      setTransfers(Array.isArray(tRes?.data) ? tRes.data : []);
      setExceptions(Array.isArray(eRes?.data) ? eRes.data : []);
      setCustomers(Array.isArray(cRes?.data) ? cRes.data : []);
      setFcs(Array.isArray(fcRes?.data) ? fcRes.data : []);
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleCreate = async () => {
    const v = await createForm.validateFields();
    await request.post('/fba/transfers', v);
    message.success(tr('FBA transfer created', 'FBA 转运单已创建'));
    setCreateOpen(false);
    createForm.resetFields();
    loadAll();
  };

  const runStep = async (id: string, endpoint: string, okMsg: string) => {
    await request.post(`/fba/transfers/${id}/${endpoint}`, {});
    message.success(okMsg);
    loadAll();
  };

  const handleFlagException = async () => {
    if (!exTarget) return;
    const v = await exForm.validateFields();
    await request.post(`/fba/transfers/${exTarget.id}/exception`, v);
    message.success(tr('Transfer exception logged', '已登记 FBA 转运异常'));
    setExTarget(null);
    exForm.resetFields();
    loadAll();
  };

  const resolveEx = async (exId: string, action: 'RESUME' | 'CANCEL') => {
    await request.post(`/fba/transfers/exceptions/${exId}/resolve`, { action });
    message.success(tr('Exception resolved', '转运异常已处理'));
    loadAll();
  };

  return (
    <div className="space-y-4">
      <V4PageHeader
        title={tr('FBA Transfers & Exceptions', 'FBA 转运与异常管理')}
        subtitle={tr(
          'Track first-mile receipt, carton/label prep, same-warehouse shortcut dispatch, last-mile handover & transfer exceptions.',
          '全流程追踪 FBA 头程收货、装箱贴标、头程/尾程签出（支持同仓直派）与转运异常处理。',
        )}
        extra={
          <Button type="primary" onClick={() => setCreateOpen(true)}>
            {tr('New FBA Transfer', '新建 FBA 转运单')}
          </Button>
        }
      />

      <V4Card>
        <Tabs
          items={[
            {
              key: 'transfers',
              label: tr(`FBA Transfers (${transfers.length})`, `FBA 转运列表 (${transfers.length})`),
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  loading={loading}
                  dataSource={transfers}
                  scroll={{ x: 'max-content' }}
                  columns={[
                    { title: tr('Transfer No', '转运单号'), dataIndex: 'transferNo', render: (v) => <span className="font-mono font-bold">{v}</span> },
                    { title: tr('Customer', '客户'), render: (_, r) => r.customer ? `${r.customer.code} · ${r.customer.name}` : '—' },
                    { title: 'FC', dataIndex: 'fcCode', render: (v) => <Tag color="blue">{v}</Tag> },
                    { title: tr('Boxes (Exp/Rcv)', '箱数(预/收)'), render: (_, r) => `${r.expectedBoxes} / ${r.receivedBoxes}` },
                    { title: tr('Status', '状态'), dataIndex: 'status', render: (v: string) => <Tag color={v === 'COMPLETED' ? 'green' : v === 'EXCEPTION' ? 'red' : 'blue'}>{v}</Tag> },
                    {
                      title: tr('Actions', '流转操作'),
                      render: (_, r) => (
                        <Space size="small">
                          {r.status === 'PENDING' && (
                            <Button size="small" type="primary" onClick={() => runStep(r.id, 'first-mile-receive', tr('First-mile received', '头程已收货'))}>
                              {tr('1st-Mile Rcv', '头程收货')}
                            </Button>
                          )}
                          {r.status === 'FIRST_MILE_RECEIVED' && (
                            <Button size="small" type="primary" onClick={() => runStep(r.id, 'pack-label', tr('Packed & labeled', '已装箱贴标'))}>
                              {tr('Pack & Label', '装箱贴标')}
                            </Button>
                          )}
                          {r.status === 'PACKED_LABELED' && (
                            <>
                              <Button size="small" onClick={() => runStep(r.id, 'first-mile-dispatch', tr('First-mile dispatched', '头程已签出'))}>
                                {tr('1st-Mile Ship', '头程签出')}
                              </Button>
                              <Button size="small" type="primary" onClick={() => runStep(r.id, 'last-mile-dispatch', tr('Direct last-mile dispatched', '同仓直派尾程已签出'))}>
                                {tr('Direct Last-Mile', '同仓尾程签出')}
                              </Button>
                            </>
                          )}
                          {r.status === 'FIRST_MILE_DISPATCHED' && (
                            <Button size="small" type="primary" onClick={() => runStep(r.id, 'last-mile-receive', tr('Last-mile received', '尾程已收货'))}>
                              {tr('Last-Mile Rcv', '尾程收货')}
                            </Button>
                          )}
                          {r.status === 'LAST_MILE_RECEIVED' && (
                            <Button size="small" type="primary" onClick={() => runStep(r.id, 'last-mile-dispatch', tr('Last-mile dispatched', '尾程已签出'))}>
                              {tr('Last-Mile Ship', '尾程签出')}
                            </Button>
                          )}
                          {r.status === 'LAST_MILE_DISPATCHED' && (
                            <Button size="small" type="primary" onClick={() => runStep(r.id, 'complete', tr('Delivered to FC', '已送达 FC 完工'))}>
                              {tr('Complete', '送达完工')}
                            </Button>
                          )}
                          {!['COMPLETED', 'CANCELLED', 'EXCEPTION'].includes(r.status) && (
                            <Button size="small" danger onClick={() => setExTarget(r)}>
                              {tr('Flag Issue', '标异常')}
                            </Button>
                          )}
                        </Space>
                      ),
                    },
                  ]}
                />
              ),
            },
            {
              key: 'exceptions',
              label: tr(`Transfer Exceptions (${exceptions.length})`, `转运异常列表 (${exceptions.length})`),
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  loading={loading}
                  dataSource={exceptions}
                  columns={[
                    { title: tr('Exception No', '异常号'), dataIndex: 'exceptionNo', render: (v) => <span className="font-mono font-semibold">{v}</span> },
                    { title: tr('Transfer No', '转运单号'), render: (_, r) => <span className="font-mono">{r.transfer?.transferNo}</span> },
                    { title: tr('Type', '类型'), dataIndex: 'type', render: (v) => <Tag color="red">{v}</Tag> },
                    { title: tr('Reason', '原因'), dataIndex: 'reason' },
                    { title: tr('Status', '状态'), dataIndex: 'status', render: (v) => <Tag color={v === 'RESOLVED' ? 'green' : 'orange'}>{v}</Tag> },
                    {
                      title: tr('Action', '处理'),
                      render: (_, r) =>
                        r.status === 'OPEN' ? (
                          <Space size="small">
                            <Button size="small" type="primary" onClick={() => resolveEx(r.id, 'RESUME')}>
                              {tr('Resume', '恢复流转')}
                            </Button>
                            <Button size="small" danger onClick={() => resolveEx(r.id, 'CANCEL')}>
                              {tr('Cancel Transfer', '取消转运单')}
                            </Button>
                          </Space>
                        ) : (
                          r.resolution || '—'
                        ),
                    },
                  ]}
                />
              ),
            },
          ]}
        />
      </V4Card>

      <Modal open={createOpen} title={tr('New FBA Transfer', '新建 FBA 转运单')} onCancel={() => setCreateOpen(false)} onOk={handleCreate}>
        <Form form={createForm} layout="vertical" initialValues={{ expectedBoxes: 5 }}>
          <Form.Item name="customerId" label={tr('Customer', '客户')} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={customers.map((c) => ({ value: c.id, label: formatCustomerLabel(c) }))} />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="fcCode" label={tr('Amazon FC', '目标 FC 仓')} rules={[{ required: true }]}>
              <Select showSearch options={fcs.map((f) => ({ value: f.fcCode, label: `${f.fcCode} (${f.countryCode})` }))} />
            </Form.Item>
            <Form.Item name="expectedBoxes" label={tr('Expected Boxes', '预报箱数')} rules={[{ required: true }]}><InputNumber min={1} className="w-full" /></Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="amazonShipmentId" label="Amazon Shipment ID"><Input /></Form.Item>
            <Form.Item name="firstMileTrackingNo" label={tr('First-Mile Tracking', '头程运单号')}><Input /></Form.Item>
          </div>
        </Form>
      </Modal>

      <Modal open={!!exTarget} title={tr(`Flag Transfer Exception — ${exTarget?.transferNo ?? ''}`, `登记转运异常 — ${exTarget?.transferNo ?? ''}`)} onCancel={() => setExTarget(null)} onOk={handleFlagException}>
        <Form form={exForm} layout="vertical" initialValues={{ type: 'DAMAGE' }}>
          <Form.Item name="type" label={tr('Exception Type', '异常类型')} rules={[{ required: true }]}>
            <Select options={['DAMAGE', 'SHORTAGE', 'LABEL_ERROR', 'FC_REJECT', 'OTHER'].map((v) => ({ value: v, label: v }))} />
          </Form.Item>
          <Form.Item name="reason" label={tr('Reason', '详细原因')} rules={[{ required: true }]}>
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default FbaTransfersPage;
