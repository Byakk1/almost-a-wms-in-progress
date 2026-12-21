import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Checkbox, Form, Input, InputNumber, Select, Space, Table, Tag } from 'antd';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import FloorShell, { playScanTone } from './FloorShell';

const FbaPackStation: React.FC = () => {
  const { tr } = useI18n();
  const [orders, setOrders] = useState<any[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState<string>('');
  const [alerts, setAlerts] = useState<string[]>([]);
  const [packForm] = Form.useForm();
  const [reForm] = Form.useForm();
  const [busy, setBusy] = useState(false);

  const loadOrders = useCallback(async () => {
    try {
      const res: any = await request.get('/fba/orders');
      const eligible = (res?.data ?? []).filter((o: any) => ['PICKED', 'PACKED'].includes(o.status));
      setOrders(eligible);
    } catch {
      // handled by interceptor
    }
  }, []);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  const handlePackCarton = async () => {
    if (!selectedOrderId) {
      message.warning(tr('Select an FBA order first', '请先选择待装箱 FBA 订单'));
      return;
    }
    const v = await packForm.validateFields();
    setBusy(true);
    try {
      const res: any = await request.post(`/fba/orders/${selectedOrderId}/cartons`, v);
      const nextAlerts: string[] = res?.data?.complianceAlerts ?? [];
      setAlerts(nextAlerts);
      playScanTone(nextAlerts.length ? 'err' : 'ok');
      message.success(tr(`Packed carton ${res?.data?.carton?.cartonNo}`, `装箱成功 ${res?.data?.carton?.cartonNo}`));
      packForm.resetFields(['boxLabelCode', 'actualWeightKg']);
      loadOrders();
    } catch {
      playScanTone('err');
    } finally {
      setBusy(false);
    }
  };

  const handleRemeasure = async () => {
    const v = await reForm.validateFields();
    setBusy(true);
    try {
      const res: any = await request.put(`/fba/cartons/${encodeURIComponent(v.cartonNo.trim())}/remeasure`, {
        lengthCm: v.lengthCm,
        widthCm: v.widthCm,
        heightCm: v.heightCm,
        actualWeightKg: v.actualWeightKg,
      });
      const nextAlerts: string[] = res?.data?.complianceAlerts ?? [];
      setAlerts(nextAlerts);
      playScanTone(nextAlerts.length ? 'err' : 'ok');
      message.success(
        tr(
          `Remeasured ${v.cartonNo} (delta ${res?.data?.carton?.remeasureDeltaKg ?? 0}kg)`,
          `重测完成 ${v.cartonNo}（差值 ${res?.data?.carton?.remeasureDeltaKg ?? 0}kg）`,
        ),
      );
      reForm.resetFields(['cartonNo']);
      loadOrders();
    } catch {
      playScanTone('err');
    } finally {
      setBusy(false);
    }
  };

  const activeOrder = orders.find((o) => o.id === selectedOrderId);

  return (
    <FloorShell
      stationCode="S12"
      titleEn="FBA Pack & Remeasure"
      titleZh="FBA 装箱与重测工位"
      subtitleEn="Pack FBA cartons or scan carton codes to remeasure with Amazon 22.7kg / 63.5cm soft compliance alerts."
      subtitleZh="执行 FBA 订单装箱或扫箱号重测复核；超过 22.7kg 或单边 63.5cm 自动触发 TEAM LIFT / OVERSIZE 合规标预警。"
      badge={<Tag color="purple">{orders.length} {tr('Ready', '待装箱')}</Tag>}
    >
      {alerts.length > 0 && (
        <Alert
          type="warning"
          showIcon
          className="mb-4"
          message={tr('Amazon FBA Compliance Alert (Soft Warning — Saved)', 'Amazon FBA 外箱合规软预警（已保存箱规，请贴警示标）')}
          description={alerts.join(' · ')}
        />
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="rounded-2xl p-5 border space-y-4" style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border)' }}>
          <div className="text-[15px] font-bold">{tr('1. FBA Order Carton Packing', '1. FBA 订单装箱')}</div>
          <Select
            className="w-full"
            showSearch
            optionFilterProp="label"
            placeholder={tr('Select PICKED / PACKED FBA order...', '选择待装箱 FBA 订单…')}
            value={selectedOrderId || undefined}
            onChange={(v) => setSelectedOrderId(v)}
            options={orders.map((o) => ({ value: o.id, label: `${o.orderNo} · ${o.fcCode} (${o.status} · ${o.totalCartons} ${tr('ctns', '箱')})` }))}
          />
          <Form form={packForm} layout="vertical" initialValues={{ pieces: 10, lengthCm: 50, widthCm: 40, heightCm: 35, actualWeightKg: 15, markOrderPacked: true }}>
            <div className="grid grid-cols-2 gap-3">
              <Form.Item name="boxLabelCode" label={tr('Box Label (Optional)', '外箱箱唛号(可选)')}><Input /></Form.Item>
              <Form.Item name="pieces" label={tr('Pieces in Box', '箱内件数')} rules={[{ required: true }]}><InputNumber min={1} className="w-full" /></Form.Item>
            </div>
            <div className="grid grid-cols-4 gap-2">
              <Form.Item name="lengthCm" label="L(cm)" rules={[{ required: true }]}><InputNumber min={1} className="w-full" /></Form.Item>
              <Form.Item name="widthCm" label="W(cm)" rules={[{ required: true }]}><InputNumber min={1} className="w-full" /></Form.Item>
              <Form.Item name="heightCm" label="H(cm)" rules={[{ required: true }]}><InputNumber min={1} className="w-full" /></Form.Item>
              <Form.Item name="actualWeightKg" label="Wt(kg)" rules={[{ required: true }]}><InputNumber min={0.1} step={0.1} className="w-full" /></Form.Item>
            </div>
            <Form.Item name="markOrderPacked" valuePropName="checked">
              <Checkbox>{tr('Mark order PACKED after adding carton', '装箱后将 FBA 订单推进为「已装箱」')}</Checkbox>
            </Form.Item>
            <Button type="primary" size="large" block loading={busy} onClick={handlePackCarton}>
              {tr('Seal FBA Carton', '确认 FBA 装箱')}
            </Button>
          </Form>

          {activeOrder?.cartons?.length > 0 && (
            <Table<any>
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={activeOrder.cartons}
              columns={[
                { title: tr('Carton', '箱号'), dataIndex: 'cartonNo', render: (v) => <span className="font-mono font-semibold">{v}</span> },
                { title: tr('Wt / Charge', '实重/计费'), render: (_, r) => `${r.remeasuredWeightKg ?? r.actualWeightKg} / ${r.chargeWeightKg}kg` },
                {
                  title: tr('Flags', '预警'),
                  render: (_, r) => (
                    <Space size={4}>
                      {r.isOverweight && <Tag color="red">TEAM LIFT</Tag>}
                      {r.isOversize && <Tag color="orange">OVERSIZE</Tag>}
                    </Space>
                  ),
                },
              ]}
            />
          )}
        </div>

        <div className="rounded-2xl p-5 border space-y-4" style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border)' }}>
          <div className="text-[15px] font-bold">{tr('2. FBA Carton Remeasurement', '2. FBA 装箱重测复核')}</div>
          <Form form={reForm} layout="vertical" initialValues={{ lengthCm: 50, widthCm: 40, heightCm: 35, actualWeightKg: 16 }}>
            <Form.Item name="cartonNo" label={tr('Scan FBA Carton No *', '扫描 FBA 箱号 *')} rules={[{ required: true }]}>
              <Input size="large" placeholder="FBAC-..." className="font-mono" />
            </Form.Item>
            <div className="grid grid-cols-4 gap-2">
              <Form.Item name="lengthCm" label="L(cm)" rules={[{ required: true }]}><InputNumber min={1} className="w-full" /></Form.Item>
              <Form.Item name="widthCm" label="W(cm)" rules={[{ required: true }]}><InputNumber min={1} className="w-full" /></Form.Item>
              <Form.Item name="heightCm" label="H(cm)" rules={[{ required: true }]}><InputNumber min={1} className="w-full" /></Form.Item>
              <Form.Item name="actualWeightKg" label="New Wt(kg)" rules={[{ required: true }]}><InputNumber min={0.1} step={0.1} className="w-full" /></Form.Item>
            </div>
            <Button type="primary" size="large" block loading={busy} onClick={handleRemeasure}>
              {tr('Submit Remeasurement', '提交重测数据并计算差值')}
            </Button>
          </Form>
        </div>
      </div>
    </FloorShell>
  );
};

export default FbaPackStation;
