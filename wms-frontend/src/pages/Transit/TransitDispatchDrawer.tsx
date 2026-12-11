import React, { useCallback, useEffect, useState } from 'react';
import { Button, Drawer, Form, Input, Modal, Select, Space, Table, Tag } from 'antd';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';

interface Props {
  open: boolean;
  onClose: () => void;
}

export const TransitDispatchDrawer: React.FC<Props> = ({ open, onClose }) => {
  const { tr } = useI18n();
  const [dispatches, setDispatches] = useState<any[]>([]);
  const [measuredBoxes, setMeasuredBoxes] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [form] = Form.useForm();

  const loadAll = useCallback(async () => {
    if (!open) return;
    setLoading(true);
    try {
      const [dRes, bRes]: any[] = await Promise.all([
        request.get('/transit-ops/dispatches'),
        request.get('/boxes', { params: { status: 'MEASURED', ownerType: 'TRANSIT', pageSize: 100 } }),
      ]);
      setDispatches(Array.isArray(dRes?.data) ? dRes.data : []);
      setMeasuredBoxes((bRes?.data ?? []).filter((b: any) => !b.transitDispatchId));
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, [open]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleCreate = async () => {
    const v = await form.validateFields();
    await request.post('/transit-ops/dispatches', v);
    message.success(tr('Transit dispatch manifest created', '中转出货单已创建'));
    setCreateOpen(false);
    form.resetFields();
    loadAll();
  };

  const runAction = async (id: string, endpoint: string, okMsg: string) => {
    await request.post(`/transit-ops/dispatches/${id}/${endpoint}`);
    message.success(okMsg);
    loadAll();
  };

  return (
    <>
      <Drawer
        open={open}
        title={tr('Transit Dispatch Manifests', '中转集货出货单管理')}
        width={780}
        onClose={onClose}
        extra={
          <Button type="primary" onClick={() => setCreateOpen(true)}>
            {tr('New Dispatch Manifest', '新建中转出货单')}
          </Button>
        }
      >
        <Table
          rowKey="id"
          size="small"
          loading={loading}
          dataSource={dispatches}
          columns={[
            { title: tr('Dispatch No', '出货单号'), dataIndex: 'dispatchNo', render: (v) => <span className="font-mono font-bold">{v}</span> },
            { title: tr('Carrier', '承运商'), dataIndex: 'carrier' },
            { title: tr('Boxes', '箱数'), dataIndex: 'boxCount', width: 64 },
            { title: tr('Charge Wt (kg)', '总计费重'), dataIndex: 'totalChargeWeightKg', render: (v) => `${v} kg` },
            {
              title: tr('Status', '状态'),
              dataIndex: 'status',
              render: (v: string) => (
                <Tag color={v === 'COMPLETED' ? 'green' : v === 'DISPATCHED' ? 'blue' : v === 'CANCELLED' ? 'default' : 'orange'}>
                  {v}
                </Tag>
              ),
            },
            {
              title: tr('Action', '操作'),
              render: (_, r) => (
                <Space size="small">
                  {r.status === 'DRAFT' && (
                    <Button size="small" type="primary" onClick={() => runAction(r.id, 'dispatch', tr('Dispatched & signed out boxes', '已发运并批量签出关联箱'))}>
                      {tr('Dispatch', '确认发运')}
                    </Button>
                  )}
                  {r.status === 'DISPATCHED' && (
                    <Button size="small" onClick={() => runAction(r.id, 'complete', tr('Dispatch completed', '已签收完工'))}>
                      {tr('Complete', '确认送达')}
                    </Button>
                  )}
                  {r.status === 'DRAFT' && (
                    <Button size="small" danger onClick={() => runAction(r.id, 'cancel', tr('Dispatch cancelled', '已取消'))}>
                      {tr('Cancel', '取消')}
                    </Button>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </Drawer>

      <Modal
        open={createOpen}
        title={tr('Consolidate Measured Boxes into Dispatch', '新建中转出货单（合并已测箱子）')}
        onCancel={() => setCreateOpen(false)}
        onOk={handleCreate}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="carrier" label={tr('Carrier / Linehaul', '承运商 / 干线车队')} rules={[{ required: true }]}>
            <Input placeholder="UPS Freight / Linehaul Truck" />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="vehicleNo" label={tr('Vehicle No', '车牌号')}><Input /></Form.Item>
            <Form.Item name="sealNo" label={tr('Seal No', '铅封号')}><Input /></Form.Item>
          </div>
          <Form.Item name="destination" label={tr('Destination', '目的地')}><Input placeholder="YYZ / LAX Hub" /></Form.Item>
          <Form.Item name="boxIds" label={tr('Measured Transit Boxes', '选择已测中转箱')} rules={[{ required: true }]}>
            <Select
              mode="multiple"
              options={measuredBoxes.map((b) => ({
                value: b.id,
                label: `${b.boxNo} (${b.orderNo || '-'} · ${b.chargeWeight ?? b.actualWeight ?? 0}kg)`,
              }))}
            />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
};

export default TransitDispatchDrawer;
