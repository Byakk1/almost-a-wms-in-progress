import React, { useCallback, useEffect, useState } from 'react';
import { Button, Drawer, Form, Input, InputNumber, Modal, Select, Switch, Table, Tabs, Tag } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';

interface Props {
  open: boolean;
  onClose: () => void;
  warehouseId?: string;
}

export const WarehouseConfigDrawer: React.FC<Props> = ({ open, onClose, warehouseId }) => {
  const { tr } = useI18n();
  const [zones, setZones] = useState<any[]>([]);
  const [locTypes, setLocTypes] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [zoneOpen, setZoneOpen] = useState(false);
  const [typeOpen, setTypeOpen] = useState(false);
  const [zoneForm] = Form.useForm();
  const [typeForm] = Form.useForm();

  const loadAll = useCallback(async () => {
    if (!open) return;
    setLoading(true);
    try {
      const params = warehouseId ? { warehouseId } : {};
      const [zRes, tRes]: any[] = await Promise.all([
        request.get('/warehouse-config/zones', { params }),
        request.get('/warehouse-config/location-types', { params }),
      ]);
      setZones(Array.isArray(zRes?.data) ? zRes.data : []);
      setLocTypes(Array.isArray(tRes?.data) ? tRes.data : []);
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, [open, warehouseId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const saveZone = async () => {
    const v = await zoneForm.validateFields();
    await request.post('/warehouse-config/zones', { ...v, warehouseId });
    message.success(tr('Zone created', '仓库分区已创建'));
    setZoneOpen(false);
    zoneForm.resetFields();
    loadAll();
  };

  const saveType = async () => {
    const v = await typeForm.validateFields();
    await request.post('/warehouse-config/location-types', { ...v, warehouseId });
    message.success(tr('Location type created', '库位类型已创建'));
    setTypeOpen(false);
    typeForm.resetFields();
    loadAll();
  };

  return (
    <>
      <Drawer
        open={open}
        title={tr('Warehouse Zones & Location Types', '分区管理与库位类型配置')}
        width={720}
        onClose={onClose}
      >
        <Tabs
          items={[
            {
              key: 'zones',
              label: tr(`Zones (${zones.length})`, `分区管理 (${zones.length})`),
              children: (
                <div className="space-y-3">
                  <div className="flex justify-end">
                    <Button type="primary" size="small" onClick={() => setZoneOpen(true)}>
                      {tr('New Zone', '新增分区')}
                    </Button>
                  </div>
                  <Table
                    rowKey="id"
                    size="small"
                    loading={loading}
                    dataSource={zones}
                    columns={[
                      { title: tr('Code', '分区编码'), dataIndex: 'code', render: (v) => <span className="font-mono font-bold">{v}</span> },
                      { title: tr('Name', '名称'), dataIndex: 'name' },
                      { title: tr('Type', '用途'), dataIndex: 'zoneType', render: (v) => <Tag color="blue">{v}</Tag> },
                      { title: tr('Temp', '温控'), dataIndex: 'temperatureType', render: (v) => <Tag>{v}</Tag> },
                    ]}
                  />
                </div>
              ),
            },
            {
              key: 'types',
              label: tr(`Location Types (${locTypes.length})`, `库位类型 (${locTypes.length})`),
              children: (
                <div className="space-y-3">
                  <div className="flex justify-end">
                    <Button type="primary" size="small" onClick={() => setTypeOpen(true)}>
                      {tr('New Location Type', '新增库位类型')}
                    </Button>
                  </div>
                  <Table
                    rowKey="id"
                    size="small"
                    loading={loading}
                    dataSource={locTypes}
                    columns={[
                      { title: tr('Code', '类型码'), dataIndex: 'code', render: (v) => <span className="font-mono font-bold">{v}</span> },
                      { title: tr('Name', '名称'), dataIndex: 'name' },
                      { title: tr('Max Wt (kg)', '承重(kg)'), dataIndex: 'maxWeightKg', render: (v) => v ?? '—' },
                      { title: tr('Max Vol (CBM)', '容积(CBM)'), dataIndex: 'maxVolumeCbm', render: (v) => v ?? '—' },
                      { title: tr('Mixed SKU', '混放'), dataIndex: 'allowMixedSku', render: (v: boolean) => (v ? tr('Yes', '允许') : tr('No', '禁止')) },
                    ]}
                  />
                </div>
              ),
            },
          ]}
        />
      </Drawer>

      <Modal open={zoneOpen} title={tr('New Warehouse Zone', '新增仓库分区')} onCancel={() => setZoneOpen(false)} onOk={saveZone}>
        <Form form={zoneForm} layout="vertical" initialValues={{ zoneType: 'STORAGE', temperatureType: 'AMBIENT' }}>
          <Form.Item name="code" label={tr('Zone Code', '分区编码')} rules={[{ required: true }]}><Input placeholder="Z-PICK-A" /></Form.Item>
          <Form.Item name="name" label={tr('Name', '名称')} rules={[{ required: true }]}><Input placeholder={tr('Fast Pick Zone A', '一件代发快拣区 A')} /></Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="zoneType" label={tr('Zone Type', '分区用途')}>
              <Select options={['RECEIVING', 'STORAGE', 'PICK', 'TRANSIT', 'RETURNS', 'FBA', 'QUARANTINE'].map((v) => ({ value: v, label: v }))} />
            </Form.Item>
            <Form.Item name="temperatureType" label={tr('Temp', '温控属性')}>
              <Select options={['AMBIENT', 'COLD', 'FROZEN'].map((v) => ({ value: v, label: v }))} />
            </Form.Item>
          </div>
        </Form>
      </Modal>

      <Modal open={typeOpen} title={tr('New Location Type', '新增库位类型')} onCancel={() => setTypeOpen(false)} onOk={saveType}>
        <Form form={typeForm} layout="vertical" initialValues={{ allowMixedSku: true }}>
          <Form.Item name="code" label={tr('Code', '类型编码')} rules={[{ required: true }]}><Input placeholder="PALLET-STD" /></Form.Item>
          <Form.Item name="name" label={tr('Name', '名称')} rules={[{ required: true }]}><Input placeholder={tr('Standard High-Bay Pallet Rack', '标准托盘高位架')} /></Form.Item>
          <div className="grid grid-cols-3 gap-2">
            <Form.Item name="lengthCm" label="L (cm)"><InputNumber min={0} className="w-full" /></Form.Item>
            <Form.Item name="widthCm" label="W (cm)"><InputNumber min={0} className="w-full" /></Form.Item>
            <Form.Item name="heightCm" label="H (cm)"><InputNumber min={0} className="w-full" /></Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="maxWeightKg" label={tr('Max Weight (kg)', '最大承重(kg)')}><InputNumber min={0} className="w-full" /></Form.Item>
            <Form.Item name="allowMixedSku" label={tr('Allow Mixed SKU', '允许混放 SKU')} valuePropName="checked"><Switch /></Form.Item>
          </div>
        </Form>
      </Modal>
    </>
  );
};

export default WarehouseConfigDrawer;
