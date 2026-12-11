import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Input, Alert, InputNumber, Form } from 'antd';
import {
  ScanOutlined,
  SaveOutlined,
  ScissorOutlined,
  CalculatorOutlined,
} from '@ant-design/icons';
import request, { isStaleError } from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  IconTransit,
  IconWarehouse,
  V4Card,
  V4DataTable,
  V4KpiCard,
  V4PageHeader,
  V4StatusPill,
  type V4Column,
} from '../../../components/v4';

interface BoxMeasure {
  key: string;
  boxNo: string;
  orderNo: string;
  length?: number;
  width?: number;
  height?: number;
  actualWeight?: number;
  volWeight?: number;
  chargeWeight?: number;
  status: 'PENDING' | 'DONE';
  measuredAt?: string;
}

// Subset of the Box returned by GET /boxes and PUT /boxes/:boxNo/measure.
interface BackendBox {
  boxNo: string;
  orderNo: string;
  volWeight?: number;
  chargeWeight?: number;
  measuredAt?: string;
}

const BoxMeasurePage: React.FC = () => {
  const { tr } = useI18n();
  const scanRef = useRef<any>(null);
  const canMeasure = useCan('box.measure'); // PUT /boxes/:boxNo/measure — OPS roles only

  const [scanValue, setScanValue] = useState('');
  const [current, setCurrent] = useState<BoxMeasure | null>(null);
  const [boxes, setBoxes] = useState<BoxMeasure[]>([]);
  const [lastMsg, setLastMsg] = useState('');
  const [lastStatus, setLastStatus] = useState<'idle' | 'ok' | 'error'>('idle');
  const [pendingTotal, setPendingTotal] = useState(0);
  const [pendingQueue, setPendingQueue] = useState<BackendBox[]>([]);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();

  // Pending count & queue list come from the server.
  const loadPendingTotal = useCallback(async () => {
    try {
      const res: any = await request.get('/boxes', {
        params: { status: 'PENDING', ownerType: 'TRANSIT', pageSize: 30 },
      });
      setPendingTotal(res?.pagination?.total ?? 0);
      setPendingQueue(Array.isArray(res?.data) ? res.data : []);
    } catch {
      // request.ts interceptor surfaces errors
    }
  }, []);

  useEffect(() => {
    void loadPendingTotal();
    scanRef.current?.focus();
  }, [loadPendingTotal]);

  const calcVolWeight = (l?: number, w?: number, h?: number) =>
    l && w && h ? parseFloat(((l * w * h) / 5000).toFixed(3)) : undefined;

  const handleScan = async (val: string) => {
    const v = val.trim();
    if (!v) return;
    // Local check first: a box saved in this session is no longer PENDING server-side.
    if (boxes.find((b) => b.boxNo === v)) {
      setLastMsg(tr(`${v} has already been measured`, `${v} 已测量`));
      setLastStatus('ok');
      setScanValue('');
      return;
    }
    try {
      const res: any = await request.get('/boxes', {
        params: { boxNo: v, status: 'PENDING', ownerType: 'TRANSIT' },
      });
      const box: BackendBox | undefined = res?.data?.[0];
      if (!box) {
        setLastStatus('error');
        setLastMsg(tr(`Unknown or already measured box: ${v}`, `未知箱号：${v}`));
        setScanValue('');
        return;
      }
      setCurrent({ key: v, boxNo: box.boxNo, orderNo: box.orderNo, status: 'PENDING' });
      setLastStatus('ok');
      setLastMsg(
        tr(
          `Loaded box ${v} (${box.orderNo}). Enter dimensions and weight.`,
          `已加载箱子 ${v}（${box.orderNo}），请填写尺寸和重量`
        )
      );
      setScanValue('');
      form.resetFields();
    } catch {
      // request.ts interceptor surfaces errors
    }
  };

  const handleSave = async () => {
    let vals: any;
    try {
      vals = await form.validateFields();
    } catch {
      return;
    }
    if (!current) return;
    setSaving(true);
    try {
      const res: any = await request.put(`/boxes/${current.boxNo}/measure`, {
        length: vals.length,
        width: vals.width,
        height: vals.height,
        actualWeight: vals.actualWeight,
      });
      // Server computes volumetric / chargeable weight — it is the source of truth.
      const saved: BackendBox = res?.data ?? {};
      const done: BoxMeasure = {
        ...current,
        ...vals,
        volWeight: saved.volWeight,
        chargeWeight: saved.chargeWeight,
        status: 'DONE',
        measuredAt: new Date(saved.measuredAt ?? Date.now()).toLocaleTimeString('zh-CN'),
      };
      setBoxes((prev) => [done, ...prev]);
      message.success(
        tr(
          `${current.boxNo} measured. Chargeable weight: ${saved.chargeWeight} kg`,
          `${current.boxNo} 测量完成，计费重：${saved.chargeWeight} kg`
        )
      );
      setCurrent(null);
      form.resetFields();
      void loadPendingTotal();
      scanRef.current?.focus();
    } catch (err) {
      if (isStaleError(err)) {
        setCurrent(null);
        form.resetFields();
        void loadPendingTotal();
      }
    } finally {
      setSaving(false);
    }
  };

  const alertType: Record<string, 'success' | 'error' | 'warning'> = {
    ok: 'success',
    error: 'error',
    idle: 'success',
  };

  const columns: V4Column<BoxMeasure>[] = [
    {
      key: 'boxNo',
      title: tr('Box #', '箱号'),
      dataIndex: 'boxNo',
      render: (r) => (
        <code className="v4-mono text-[12px] bg-v4-elevated border border-v4-border text-v4-ink px-2 py-0.5 rounded-full">
          {r.boxNo}
        </code>
      ),
    },
    {
      key: 'orderNo',
      title: tr('Order #', '订单'),
      dataIndex: 'orderNo',
      mono: true,
    },
    {
      key: 'dims',
      title: tr('Dimensions (cm)', '尺寸(cm)'),
      mono: true,
      render: (r) => (r.length ? `${r.length}×${r.width}×${r.height}` : '—'),
    },
    {
      key: 'actualWeight',
      title: tr('Actual (kg)', '实重(kg)'),
      dataIndex: 'actualWeight',
      align: 'right',
      mono: true,
      render: (r) => r.actualWeight ?? '—',
    },
    {
      key: 'volWeight',
      title: tr('Vol. (kg)', '泡重(kg)'),
      dataIndex: 'volWeight',
      align: 'right',
      mono: true,
      render: (r) => r.volWeight ?? '—',
    },
    {
      key: 'chargeWeight',
      title: tr('Chargeable (kg)', '计费重(kg)'),
      dataIndex: 'chargeWeight',
      align: 'right',
      mono: true,
      render: (r) => (
        <span className="v4-mono font-bold text-v4-primary">{r.chargeWeight ?? '—'}</span>
      ),
    },
    {
      key: 'measuredAt',
      title: tr('Measured At', '测量时间'),
      dataIndex: 'measuredAt',
      mono: true,
      render: (r) => <span className="v4-mono text-[12px] text-v4-muted">{r.measuredAt || '—'}</span>,
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      render: () => <V4StatusPill label={tr('Measured', '已测量')} tone="green" />,
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Box Measurement Bench', '箱子测量工作台')}
        subtitle={tr(
          'Scan transit boxes, record dimensions and actual weight to auto-calculate volumetric & chargeable weight',
          '扫描中转箱，录入实测尺寸和重量，系统自动计算体积重与计费重'
        )}
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <V4KpiCard
          icon={<IconTransit size={22} />}
          value={boxes.length}
          label={tr('Measured Today (Session)', '今日已测量')}
          tone="green"
        />
        <V4KpiCard
          icon={<IconWarehouse size={22} />}
          value={pendingTotal}
          label={tr('Pending Measurement', '待测量')}
          tone="amber"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-5 lg:sticky lg:top-4">
          <V4Card
            title={
              <span className="inline-flex items-center gap-2">
                <ScanOutlined className="text-v4-primary" />
                <span>{tr('Scan & Measure', '扫码 + 录入')}</span>
              </span>
            }
          >
            <div className="space-y-4">
              <Input
                ref={scanRef}
                size="large"
                value={scanValue}
                onChange={(e) => setScanValue(e.target.value)}
                onPressEnter={() => void handleScan(scanValue)}
                placeholder={tr('Scan box barcode / Enter', '扫描箱子条码 / Enter')}
                prefix={<ScanOutlined className="text-v4-primary" />}
                autoFocus
                allowClear
                className="v4-mono"
                style={{ fontSize: 15 }}
              />

              {lastStatus !== 'idle' && (
                <Alert type={alertType[lastStatus]} message={lastMsg} showIcon />
              )}

              {current ? (
                <div className="border-t border-v4-border pt-4">
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <V4StatusPill label={<span className="v4-mono">{current.boxNo}</span>} tone="primary" />
                    <span className="v4-mono text-[12px] text-v4-muted">{current.orderNo}</span>
                  </div>

                  <Form form={form} layout="vertical" size="large">
                    <div className="grid grid-cols-3 gap-2.5">
                      <Form.Item
                        label={tr('L (cm)', '长(cm)')}
                        name="length"
                        rules={[{ required: true, message: tr('Required', '必填') }]}
                      >
                        <InputNumber min={0.1} precision={1} style={{ width: '100%' }} placeholder="L" />
                      </Form.Item>
                      <Form.Item
                        label={tr('W (cm)', '宽(cm)')}
                        name="width"
                        rules={[{ required: true, message: tr('Required', '必填') }]}
                      >
                        <InputNumber min={0.1} precision={1} style={{ width: '100%' }} placeholder="W" />
                      </Form.Item>
                      <Form.Item
                        label={tr('H (cm)', '高(cm)')}
                        name="height"
                        rules={[{ required: true, message: tr('Required', '必填') }]}
                      >
                        <InputNumber min={0.1} precision={1} style={{ width: '100%' }} placeholder="H" />
                      </Form.Item>
                    </div>

                    <Form.Item
                      label={tr('Actual Weight (kg)', '实重(kg)')}
                      name="actualWeight"
                      rules={[{ required: true, message: tr('Required', '必填') }]}
                    >
                      <InputNumber min={0.001} step={0.001} style={{ width: '100%' }} placeholder="0.000" />
                    </Form.Item>

                    {/* Live preview of volumetric & chargeable weight */}
                    <Form.Item noStyle shouldUpdate>
                      {() => {
                        const vals = form.getFieldsValue();
                        const vw = calcVolWeight(vals.length, vals.width, vals.height);
                        const aw = vals.actualWeight;
                        if (!vw && !aw) return null;
                        const cw = vw && aw ? Math.max(vw, aw) : aw || vw;
                        return (
                          <div className="mb-4 grid grid-cols-2 gap-3 rounded-[16px] bg-v4-elevated border border-v4-border p-3.5 text-center">
                            <div>
                              <div className="text-[11.5px] text-v4-muted">
                                {tr('Volumetric Wt (kg)', '体积重(kg)')}
                              </div>
                              <div className="v4-mono text-[19px] font-bold text-v4-heading mt-0.5">
                                {vw ?? '—'}
                              </div>
                            </div>
                            <div>
                              <div className="text-[11.5px] text-v4-muted">
                                {tr('Chargeable Wt (kg)', '计费重(kg)')}
                              </div>
                              <div className="v4-mono text-[19px] font-bold text-v4-primary mt-0.5">
                                {cw ?? '—'}
                              </div>
                            </div>
                          </div>
                        );
                      }}
                    </Form.Item>

                    <button
                      type="button"
                      disabled={!canMeasure || saving}
                      onClick={() => void handleSave()}
                      className="v4-btn-primary w-full h-11 text-[14px]"
                    >
                      <SaveOutlined />
                      <span>
                        {saving
                          ? tr('Saving...', '保存中...')
                          : tr('Save Measurement', '保存测量结果')}
                      </span>
                    </button>
                  </Form>
                </div>
              ) : (
                <div className="text-center py-8 text-v4-muted border-t border-v4-border">
                  <ScissorOutlined style={{ fontSize: 38, opacity: 0.25 }} />
                  <p className="mt-2 text-[13px]">
                    {tr('Scan a box number to enter dimensions & weight', '扫描箱号后在此录入尺寸和重量')}
                  </p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 rounded-[16px] bg-v4-elevated border border-v4-border p-3 text-center">
                <div>
                  <div className="v4-mono text-[20px] font-bold text-v4-green">{boxes.length}</div>
                  <div className="text-[11.5px] text-v4-muted">{tr('Measured Today', '今日已测量')}</div>
                </div>
                <div>
                  <div className="v4-mono text-[20px] font-bold text-v4-amber">{pendingTotal}</div>
                  <div className="text-[11.5px] text-v4-muted">{tr('Pending', '待测量')}</div>
                </div>
              </div>
            </div>
          </V4Card>
        </div>

        <div className="lg:col-span-7 space-y-5">
          {pendingQueue.length > 0 && (
            <V4Card
              title={tr(`Pending Measurement Queue (${pendingTotal})`, `待测量队列 (${pendingTotal})`)}
            >
              <div className="flex flex-wrap gap-2">
                {pendingQueue.map((b) => (
                  <button
                    key={b.boxNo}
                    type="button"
                    onClick={() => handleScan(b.boxNo)}
                    className="rounded-lg border border-v4-border bg-v4-elevated px-3 py-1.5 text-[12px] font-mono font-semibold hover:border-v4-primary cursor-pointer"
                  >
                    {b.boxNo}
                    {b.orderNo ? <span className="ml-1.5 text-v4-muted font-normal">({b.orderNo})</span> : null}
                  </button>
                ))}
              </div>
            </V4Card>
          )}
          <V4Card
            title={
              <span className="inline-flex items-center gap-2">
                <CalculatorOutlined className="text-v4-primary" />
                <span>{tr('Measured Records', '已测量记录')}</span>
              </span>
            }
          >
            {boxes.length === 0 ? (
              <div className="text-center py-16 text-v4-muted">
                <CalculatorOutlined style={{ fontSize: 44, opacity: 0.25 }} />
                <p className="mt-3 text-[13px]">
                  {tr('No measured records yet', '暂无已测量记录')}
                </p>
              </div>
            ) : (
              <V4DataTable
                dataSource={boxes}
                columns={columns}
                rowKey="key"
                emptyText={tr('No measured records yet', '暂无已测量记录')}
              />
            )}
          </V4Card>
        </div>
      </div>
    </div>
  );
};

export default BoxMeasurePage;
