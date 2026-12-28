import React, { useEffect, useRef, useState } from 'react';
import { Button, Divider, Form, Input, InputNumber, Select, Space, Spin, Tag } from 'antd';
import { BoxPlotOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import request, { isStaleError } from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { useI18n } from '../../../i18n';
import OrderScanLine from './OrderScanLine';
import type { OrderDetail, OrderItem } from './types';
import { message } from '../../../utils/feedback';
import { V4DataTable, V4StatusPill, type V4Column } from '../../../components/v4';
import PackingHardwareBar, { type PackingHardwareBarHandle } from '../../../components/v4/PackingHardwareBar';

interface Props {
  orderId: string;
  onCompleted: (orderNo: string) => void;
  onStale: () => void;
}

interface ParcelItemField {
  outboundItemId?: string;
  productId: string;
  qty: number;
}

interface ParcelFields {
  actualWeightKg: number;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
  pieces?: number | null;
  items?: ParcelItemField[];
}

interface MultiWeightForm {
  packages: ParcelFields[];
}

const PackPanel: React.FC<Props> = ({ orderId, onCompleted, onStale }) => {
  const { tr } = useI18n();
  const canPack = useCan('outbound.pack');
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [weighing, setWeighing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [snInput, setSnInput] = useState('');
  const [bindingSn, setBindingSn] = useState(false);
  const [packagingList, setPackagingList] = useState<Array<{ id: string; code: string; name: string; stockQty: number; unitPrice: number; currency: string }>>([]);
  const [selectedMaterialId, setSelectedMaterialId] = useState<string>('');
  const [materialQty, setMaterialQty] = useState<number>(1);
  const [cartonPlan, setCartonPlan] = useState<{
    strategy: string;
    totalBoxes: number;
    totalChargeableWeightKg: number;
    boxes: Array<{
      boxIndex: number;
      materialId: string | null;
      materialCode: string;
      materialName: string;
      lengthCm: number;
      widthCm: number;
      heightCm: number;
      actualWeightKg: number;
      chargeableWeightKg: number;
      fillRatioPct: number;
      totalPieces: number;
      items: Array<{ outboundItemId?: string; productId?: string; sku: string; qty: number }>;
    }>;
    warnings: string[];
  } | null>(null);
  const [weightForm] = Form.useForm<MultiWeightForm>();
  const hwRef = useRef<PackingHardwareBarHandle>(null);
  const [scaleLock, setScaleLock] = useState<{ locked: boolean; minKg: number | null }>({ locked: false, minKg: null });

  const reloadOrder = () => {
    request
      .get(`/outbound-orders/${orderId}`)
      .then((res: any) => {
        const detail: OrderDetail | null = res?.data ?? null;
        setOrder(detail);
      })
      .catch(() => undefined);
  };

  useEffect(() => {
    request
      .get('/warehouse-config/packaging')
      .then((res: any) => setPackagingList(Array.isArray(res?.data) ? res.data : []))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    let live = true;
    setOrder(null);
    setCartonPlan(null);
    request
      .get(`/outbound-orders/${orderId}`)
      .then((res: any) => {
        if (!live) return;
        const detail: OrderDetail | null = res?.data ?? null;
        setOrder(detail);
        // Everything already packed (a supervisor finishing someone's order): straight to the scale.
        setWeighing(!!detail && detail.items.every((i) => i.packedQty >= i.requiredQty));
      })
      .catch(() => {
        /* request.ts interceptor surfaces errors */
      });
    // PRD-406: Fetch deterministic 3D cartonization recommendation for this order
    request
      .get(`/outbound-orders/${orderId}/cartonization`, { silentError: true } as any)
      .then((res: any) => {
        if (live && res?.data) setCartonPlan(res.data);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [orderId]);

  if (!order) {
    return (
      <div className="text-center py-10">
        <Spin />
      </div>
    );
  }

  const remaining = order.items.reduce((s, i) => s + Math.max(0, i.requiredQty - i.packedQty), 0);

  const submit = async (values: MultiWeightForm) => {
    const pkgs = values.packages ?? [];
    if (pkgs.length === 0) {
      message.error(tr('Please enter at least 1 parcel', '请至少填写 1 个包裹'));
      return;
    }
    for (let idx = 0; idx < pkgs.length; idx++) {
      const p = pkgs[idx];
      const given = [p.lengthCm, p.widthCm, p.heightCm].filter((v) => v !== undefined && v !== null);
      if (given.length !== 0 && given.length !== 3) {
        message.error(
          pkgs.length > 1
            ? tr(
                `Parcel #${idx + 1}: enter all 3 dimensions (L/W/H) or leave all blank`,
                `包裹 #${idx + 1}：长、宽、高需同时填写或同时留空`,
              )
            : tr('Enter all 3 dimensions (L/W/H) or leave all blank', '长、宽、高需同时填写或同时留空'),
        );
        return;
      }
    }

    const submittedTotalKg = pkgs.reduce((s, p) => s + (Number(p?.actualWeightKg) || 0), 0);
    if (scaleLock.locked && scaleLock.minKg != null && submittedTotalKg < scaleLock.minKg - 0.005) {
      message.error(
        tr(
          `Scale weight is locked at ${scaleLock.minKg.toFixed(3)} kg — manual under-weighing is blocked`,
          `电子秤已锁定实重 ${scaleLock.minKg.toFixed(3)} kg，禁止手工改小重量`,
        ),
      );
      return;
    }

    setSubmitting(true);
    try {
      await hwRef.current?.capturePhotoIfReady();
      const sanitizeItems = (items?: ParcelItemField[]) => {
        if (!Array.isArray(items) || items.length === 0) return undefined;
        const clean = items
          .filter((it) => Boolean(it?.productId) && Number(it?.qty) > 0)
          .map((it) => ({
            ...(it.outboundItemId ? { outboundItemId: it.outboundItemId } : {}),
            productId: it.productId,
            qty: Math.trunc(Number(it.qty)),
          }));
        return clean.length > 0 ? clean : undefined;
      };
      const hasBoxItems = pkgs.some((p) => Boolean(sanitizeItems(p.items)));
      const body = {
        ...(pkgs.length === 1 && !hasBoxItems
          ? {
              actualWeightKg: pkgs[0].actualWeightKg,
              ...(pkgs[0].lengthCm != null
                ? { lengthCm: pkgs[0].lengthCm, widthCm: pkgs[0].widthCm, heightCm: pkgs[0].heightCm }
                : {}),
            }
          : {
              packages: pkgs.map((p) => {
                const cleanItems = sanitizeItems(p.items);
                return {
                  actualWeightKg: p.actualWeightKg,
                  ...(p.lengthCm != null
                    ? { lengthCm: p.lengthCm, widthCm: p.widthCm, heightCm: p.heightCm }
                    : {}),
                  ...(p.pieces != null ? { pieces: p.pieces } : {}),
                  ...(cleanItems ? { items: cleanItems } : {}),
                };
              }),
            }),
        ...(selectedMaterialId
          ? { packagingMaterials: [{ materialId: selectedMaterialId, qty: Math.max(1, materialQty) }] }
          : {}),
        ...(scaleLock.locked && scaleLock.minKg != null ? { scaleWeightKg: scaleLock.minKg } : {}),
      };
      await request.post(`/outbound-orders/${order.id}/complete-packing`, body);
      onCompleted(order.orderNo);
    } catch (err) {
      if (isStaleError(err)) onStale();
    } finally {
      setSubmitting(false);
    }
  };

  const columns: V4Column<OrderItem>[] = [
    {
      key: 'sku',
      title: 'SKU',
      width: 160,
      mono: true,
      render: (r) => (
        <code className="v4-mono text-[12px] bg-v4-elevated border border-v4-border text-v4-heading px-2 py-0.5 rounded-[8px]">
          {r.sku}
        </code>
      ),
    },
    {
      key: 'productName',
      title: tr('Product', '商品名称'),
      render: (r) => <span className="font-medium text-v4-ink">{r.productName}</span>,
    },
    {
      key: 'requiredQty',
      title: tr('Req', '需求'),
      dataIndex: 'requiredQty',
      width: 80,
      align: 'right',
      mono: true,
    },
    {
      key: 'pickedQty',
      title: tr('Picked', '已拣'),
      dataIndex: 'pickedQty',
      width: 80,
      align: 'right',
      mono: true,
    },
    {
      key: 'packedQty',
      title: tr('Packed', '已打包'),
      width: 100,
      align: 'right',
      render: (r) =>
        r.packedQty >= r.requiredQty ? (
          <V4StatusPill label={<span className="v4-mono">{r.packedQty}</span>} tone="green" />
        ) : (
          <span className="v4-mono font-bold text-v4-amber">{r.packedQty}</span>
        ),
    },
  ];

  const serializedItems = (order.items as Array<OrderItem & { hasSerialNumber?: boolean; boundSerialNos?: string[] }>).filter(
    (i) => i.hasSerialNumber,
  );

  const handleBindSn = async () => {
    const sn = snInput.trim();
    if (!sn) return;
    setBindingSn(true);
    try {
      await request.post('/serials/bind-outbound', {
        outboundOrderId: order.id,
        serialNos: [sn],
      });
      message.success(tr(`Bound SN ${sn}`, `已绑定序列号 ${sn}`));
      setSnInput('');
      reloadOrder();
    } catch {
      // handled by interceptor
    } finally {
      setBindingSn(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {serializedItems.length > 0 && (
        <div className="rounded-[14px] border border-purple-300/60 bg-purple-50/40 px-4 py-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-bold text-v4-heading">
              <Tag color="purple">SN</Tag>
              {tr('Serial Number Binding Required Before Seal', '序列号强控绑定（未绑齐不可完成打包）')}
            </span>
            <span className="font-mono text-[12px]">
              {serializedItems.reduce((s, i) => s + (i.boundSerialNos?.length ?? 0), 0)} /{' '}
              {serializedItems.reduce((s, i) => s + i.requiredQty, 0)}
            </span>
          </div>
          <Space.Compact className="w-full">
            <Input
              value={snInput}
              onChange={(e) => setSnInput(e.target.value)}
              onPressEnter={handleBindSn}
              placeholder={tr('Scan in-stock Serial No to bind...', '扫描在库序列号并回车绑定…')}
              className="font-mono"
            />
            <Button type="primary" loading={bindingSn} onClick={handleBindSn}>
              {tr('Bind SN', '绑定 SN')}
            </Button>
          </Space.Compact>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] bg-v4-elevated border border-v4-border px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="v4-mono font-bold text-v4-heading">{order.orderNo}</span>
          <span className="text-v4-muted">·</span>
          <span className="text-v4-ink font-medium">{order.customerName}</span>
        </div>
        <V4StatusPill
          label={
            weighing
              ? tr('Weighing Stage', '称重环节')
              : remaining > 0
                ? tr(`${remaining} left`, `待打 ${remaining} 件`)
                : tr('Ready to Weigh', '可进入称重')
          }
          tone={weighing ? 'primary' : remaining > 0 ? 'amber' : 'green'}
        />
      </div>

      {!weighing && (
        <OrderScanLine
          order={order}
          endpoint="pack"
          field="packedQty"
          verb={tr('packed', '打包')}
          disabled={!canPack}
          onScanned={(sku, packedQty) =>
            setOrder(
              (prev) =>
                prev && {
                  ...prev,
                  items: prev.items.map((i) => (i.sku === sku ? { ...i, packedQty } : i)),
                },
            )
          }
          onStale={onStale}
        />
      )}

      <V4DataTable<OrderItem>
        columns={columns}
        dataSource={order.items}
        rowKey="sku"
        pagination={false}
      />

      {weighing ? (
        <div className="space-y-3">
          {cartonPlan && cartonPlan.boxes.length > 0 && (
            <div className="rounded-xl border border-v4-border bg-v4-elevated/70 p-3 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-[12.5px] font-bold text-v4-heading">
                  <BoxPlotOutlined className="text-v4-primary" />
                  <span>{tr('3D Carton Recommendation', '3D 智能推荐箱型')}</span>
                  <Tag color="blue">{cartonPlan.totalBoxes} {tr('box(es)', '箱')}</Tag>
                  <span className="v4-mono text-[12px] text-v4-muted">
                    {tr('Est. Charge Wt', '预估计费重')}: {cartonPlan.totalChargeableWeightKg} kg
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5 text-[11.5px]">
                  {cartonPlan.boxes.map((b) => (
                    <Tag key={b.boxIndex} className="v4-mono">
                      #{b.boxIndex} {b.materialCode} ({b.lengthCm}×{b.widthCm}×{b.heightCm}cm · {b.fillRatioPct}% · {b.totalPieces}pcs)
                    </Tag>
                  ))}
                </div>
                {cartonPlan.warnings.length > 0 && (
                  <div className="text-[11px] text-amber-600">{cartonPlan.warnings[0]}</div>
                )}
              </div>
              <Button
                size="small"
                type="primary"
                onClick={() => {
                  const nextPkgs = cartonPlan.boxes.map((b) => {
                    const boxItems = (b.items ?? [])
                      .filter((it) => Boolean(it.productId) && it.qty > 0)
                      .map((it) => ({
                        ...(it.outboundItemId ? { outboundItemId: it.outboundItemId } : {}),
                        productId: it.productId as string,
                        qty: it.qty,
                      }));
                    return {
                      actualWeightKg: b.actualWeightKg > 0 ? b.actualWeightKg : undefined,
                      lengthCm: b.lengthCm > 0 ? b.lengthCm : undefined,
                      widthCm: b.widthCm > 0 ? b.widthCm : undefined,
                      heightCm: b.heightCm > 0 ? b.heightCm : undefined,
                      pieces: b.totalPieces > 0 ? b.totalPieces : undefined,
                      ...(boxItems.length > 0 ? { items: boxItems } : {}),
                    };
                  });
                  weightForm.setFieldsValue({ packages: nextPkgs as any });
                  const firstMatId = cartonPlan.boxes[0]?.materialId;
                  if (firstMatId) {
                    setSelectedMaterialId(firstMatId);
                    setMaterialQty(cartonPlan.boxes.filter((b) => b.materialId === firstMatId).length || 1);
                  }
                  message.success(
                    tr(
                      `Applied ${cartonPlan.totalBoxes} recommended carton(s) to packing form`,
                      `已将 ${cartonPlan.totalBoxes} 个推荐箱型尺寸套用至装箱表单`,
                    ),
                  );
                }}
              >
                {tr('Apply Cartons', '一键套用推荐箱型')}
              </Button>
            </div>
          )}
          <PackingHardwareBar
            ref={hwRef}
            warehouseId={(order as any).warehouseId}
            orderId={order.id}
            orderNo={order.orderNo}
            onWeightReading={(kg) => {
              const cur = weightForm.getFieldValue('packages') ?? [{}];
              const next = cur.length > 0 ? cur.map((p: any, i: number) => (i === 0 ? { ...p, actualWeightKg: kg } : p)) : [{ actualWeightKg: kg }];
              weightForm.setFieldsValue({ packages: next });
            }}
            onTareReset={() => {
              const cur = weightForm.getFieldValue('packages') ?? [{}];
              const next = cur.length > 0 ? cur.map((p: any, i: number) => (i === 0 ? { ...p, actualWeightKg: undefined } : p)) : [{}];
              weightForm.setFieldsValue({ packages: next });
            }}
            onScaleLockChange={(locked, minKg) => setScaleLock({ locked, minKg })}
          />
          <Form<MultiWeightForm> form={weightForm} layout="vertical" initialValues={{ packages: [{}] }} onFinish={submit}>
          <Form.List name="packages">
            {(fields, { add, remove }) => (
              <div className="flex flex-col gap-3">
                {fields.map(({ key, name }, index) => (
                  <div
                    key={key}
                    className={
                      fields.length > 1
                        ? 'rounded-[16px] bg-v4-elevated border border-v4-border p-4'
                        : 'rounded-[16px] bg-v4-elevated/60 border border-v4-border p-4'
                    }
                  >
                    {fields.length > 1 && (
                      <div className="flex items-center justify-between mb-2">
                        <span className="font-semibold text-[12px] text-v4-heading v4-mono">
                          {tr(`Parcel #${index + 1}`, `包裹 #${index + 1}`)}
                        </span>
                        <Button
                          type="text"
                          danger
                          size="small"
                          icon={<DeleteOutlined />}
                          onClick={() => remove(name)}
                        >
                          {tr('Remove', '删除')}
                        </Button>
                      </div>
                    )}
                    <Space align="start" wrap>
                      <Form.Item
                        name={[name, 'actualWeightKg']}
                        label={tr('Actual Weight (kg)', '包裹实际重量（kg）')}
                        rules={[{ required: true, message: tr('Enter parcel weight', '请填写包裹实际重量') }]}
                      >
                        <InputNumber
                          aria-label={index === 0 ? 'Parcel weight' : `Parcel ${index + 1} weight`}
                          autoFocus={index === 0}
                          min={0.001}
                          precision={3}
                          style={{ width: 200 }}
                        />
                      </Form.Item>
                      {fields.length > 1 && (
                        <Form.Item name={[name, 'pieces']} label={tr('Pieces (Optional)', '箱内件数（选填）')}>
                          <InputNumber
                            aria-label={`Parcel ${index + 1} pieces`}
                            min={1}
                            precision={0}
                            style={{ width: 120 }}
                          />
                        </Form.Item>
                      )}
                    </Space>
                    <Space align="start" wrap>
                      <Form.Item name={[name, 'lengthCm']} label={tr('Length (cm)', '长（cm，选填）')}>
                        <InputNumber
                          aria-label={index === 0 ? 'Parcel length' : `Parcel ${index + 1} length`}
                          min={0.1}
                          precision={1}
                        />
                      </Form.Item>
                      <Form.Item name={[name, 'widthCm']} label={tr('Width (cm)', '宽（cm，选填）')}>
                        <InputNumber
                          aria-label={index === 0 ? 'Parcel width' : `Parcel ${index + 1} width`}
                          min={0.1}
                          precision={1}
                        />
                      </Form.Item>
                      <Form.Item name={[name, 'heightCm']} label={tr('Height (cm)', '高（cm，选填）')}>
                        <InputNumber
                          aria-label={index === 0 ? 'Parcel height' : `Parcel ${index + 1} height`}
                          min={0.1}
                          precision={1}
                        />
                      </Form.Item>
                      <Form.Item name={[name, 'items']} hidden noStyle />
                    </Space>
                  </div>
                ))}
                <Divider className="my-1" />
                {packagingList.length > 0 && (
                  <div className="rounded-xl border border-v4-border p-3 space-y-2">
                    <div className="text-[12px] font-semibold text-v4-heading">
                      {tr('Packaging Material (Optional · Auto-Deduct & Bill)', '包材选用（可选 · 自动扣库存并计入月结账单）')}
                    </div>
                    <Space wrap>
                      <Select
                        allowClear
                        style={{ width: 280 }}
                        placeholder={tr('Select carton / polybag...', '选择纸箱/物流袋…')}
                        value={selectedMaterialId || undefined}
                        onChange={(v) => setSelectedMaterialId(v || '')}
                        options={packagingList.map((m) => ({
                          value: m.id,
                          label: `${m.code} · ${m.name} (${m.unitPrice} ${m.currency} · ${tr('Stock', '库存')} ${m.stockQty})`,
                        }))}
                      />
                      <InputNumber
                        min={1}
                        value={materialQty}
                        onChange={(v) => setMaterialQty(Number(v || 1))}
                        addonBefore={tr('Qty', '数量')}
                        style={{ width: 120 }}
                      />
                    </Space>
                  </div>
                )}
                <Button
                  type="dashed"
                  block
                  icon={<PlusOutlined />}
                  disabled={!canPack}
                  onClick={() => add({})}
                >
                  {tr('Add Parcel (Multi-Box Shipment)', '添加包裹（一单多箱）')}
                </Button>
                <Button
                  type="primary"
                  htmlType="submit"
                  size="large"
                  block
                  loading={submitting}
                  disabled={!canPack}
                  icon={<BoxPlotOutlined />}
                  style={{ height: 46 }}
                >
                  {fields.length > 1
                    ? tr(
                        `Confirm Weight & Complete Packing (${fields.length} boxes)`,
                        `确认重量并完成打包（${fields.length} 箱）`,
                      )
                    : tr('Confirm Weight & Complete Packing', '确认重量并完成打包')}
                </Button>
              </div>
            )}
          </Form.List>
        </Form>
        </div>
      ) : (
        <Button
          type="primary"
          size="large"
          block
          disabled={remaining > 0 || !canPack}
          icon={<BoxPlotOutlined />}
          onClick={() => setWeighing(true)}
          style={{ height: 46 }}
        >
          {remaining > 0
            ? tr(`${remaining} unit(s) remaining`, `还差 ${remaining} 件`)
            : tr('Proceed to Weighing', '完成打包')}
        </Button>
      )}
    </div>
  );
};

export default PackPanel;
