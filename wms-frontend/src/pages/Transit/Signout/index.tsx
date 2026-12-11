import React, { useState, useRef, useEffect } from 'react';
import { Input, Alert, Select } from 'antd';
import { ScanOutlined, SendOutlined, ArrowLeftOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import request from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  IconOutbound,
  IconTransit,
  IconWarehouse,
  V4Card,
  V4DataTable,
  V4KpiCard,
  V4PageHeader,
  V4StatusPill,
  type V4Column,
} from '../../../components/v4';

const { Option } = Select;

interface SignoutBox {
  key: string;
  boxNo: string;
  orderNo: string;
  customerName: string;
  pieces: number;
  weight: number;
  destination: string;
  courier: string;
  scannedAt: string;
}

// Subset of the Box returned by GET /boxes (orderNo/customerName are flattened by the backend).
interface BackendBox {
  boxNo: string;
  orderNo: string;
  customerName: string;
  pieces: number;
  actualWeight?: number;
  chargeWeight?: number;
  destination: string;
  courier?: string;
}

const TransitSignout: React.FC = () => {
  const { tr } = useI18n();
  const navigate = useNavigate();
  const scanRef = useRef<any>(null);
  const canSignOut = useCan('box.signOut'); // POST /boxes/sign-out — OPS roles only

  const [scanValue, setScanValue] = useState('');
  const [boxes, setBoxes] = useState<SignoutBox[]>([]);
  const [lastStatus, setLastStatus] = useState<'idle' | 'ok' | 'error' | 'dup'>('idle');
  const [lastMsg, setLastMsg] = useState('');
  const [logisticsNo, setLogisticsNo] = useState('');
  const [courier, setCourier] = useState('');
  const [carriers, setCarriers] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    scanRef.current?.focus();
    request
      .get('/outbound-orders/carriers')
      .then((res: any) => setCarriers(res?.data ?? []))
      .catch(() => {
        /* request.ts interceptor surfaces errors */
      });
  }, []);

  const handleScan = async (val: string) => {
    const v = val.trim();
    if (!v) return;
    try {
      const res: any = await request.get('/boxes', {
        params: { boxNo: v, status: 'MEASURED', ownerType: 'TRANSIT' },
      });
      const box: BackendBox | undefined = res?.data?.[0];
      if (!box) {
        setLastStatus('error');
        setLastMsg(
          tr(
            `Cannot sign out ${v}: box not found, unmeasured, or belongs to an outbound order`,
            `无法签出 ${v}：箱号不存在、未测量，或该箱属于出库单（请在出库发货时签出）`
          )
        );
        setScanValue('');
        return;
      }
      if (boxes.find((b) => b.boxNo === v)) {
        setLastStatus('dup');
        setLastMsg(tr(`Duplicate scan: ${v}`, `重复扫描：${v}`));
        setScanValue('');
        return;
      }
      const row: SignoutBox = {
        key: `${v}-${Date.now()}`,
        boxNo: box.boxNo,
        orderNo: box.orderNo,
        customerName: box.customerName,
        pieces: box.pieces,
        weight: box.chargeWeight ?? box.actualWeight ?? 0, // Chargeable weight first
        destination: box.destination,
        courier: box.courier ?? '',
        scannedAt: new Date().toLocaleTimeString('zh-CN'),
      };
      setBoxes((prev) => [row, ...prev]);
      setLastStatus('ok');
      setLastMsg(`${v} — ${row.orderNo} — ${row.destination || '—'} → ${row.courier || '—'}`);
      setScanValue('');
    } catch {
      // request.ts interceptor surfaces errors
    }
  };

  const handleSubmit = async () => {
    if (boxes.length === 0) {
      message.warning(tr('Please scan at least one box', '请先扫描箱子'));
      return;
    }
    if (!logisticsNo) {
      message.warning(tr('Please enter tracking number', '请填写物流单号'));
      return;
    }
    setSubmitting(true);
    try {
      const res: any = await request.post('/boxes/sign-out', {
        boxNos: boxes.map((b) => b.boxNo),
        courier: courier || undefined,
        trackingNo: logisticsNo,
      });
      const count = res?.data?.count ?? boxes.length;
      message.success(
        tr(
          `Transit sign-out complete! ${count} box(es), Tracking #: ${logisticsNo}`,
          `中转签出完成！${count} 箱，物流单号：${logisticsNo}`
        )
      );
      setBoxes([]);
      setLogisticsNo('');
      setCourier('');
      setLastStatus('idle');
      scanRef.current?.focus();
    } catch {
      // request.ts interceptor surfaces errors
    } finally {
      setSubmitting(false);
    }
  };

  const alertType: Record<string, 'success' | 'error' | 'warning' | 'info'> = {
    ok: 'success',
    error: 'error',
    dup: 'warning',
    idle: 'info',
  };
  const totalPcs = boxes.reduce((s, b) => s + b.pieces, 0);
  const totalWt = boxes.reduce((s, b) => s + b.weight, 0);

  const columns: V4Column<SignoutBox>[] = [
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
      title: tr('Order #', '关联订单'),
      dataIndex: 'orderNo',
      mono: true,
    },
    {
      key: 'customerName',
      title: tr('Customer', '客户'),
      dataIndex: 'customerName',
    },
    {
      key: 'pieces',
      title: tr('Pieces', '件数'),
      dataIndex: 'pieces',
      align: 'right',
      mono: true,
    },
    {
      key: 'weight',
      title: tr('Weight (kg)', '重量(kg)'),
      dataIndex: 'weight',
      align: 'right',
      mono: true,
    },
    {
      key: 'destination',
      title: tr('Destination', '目的地'),
      dataIndex: 'destination',
      render: (r) =>
        r.destination ? (
          <V4StatusPill label={r.destination} tone="primary" showDot={false} />
        ) : (
          <span className="text-v4-muted">—</span>
        ),
    },
    {
      key: 'scannedAt',
      title: tr('Scanned At', '扫描时间'),
      dataIndex: 'scannedAt',
      mono: true,
      render: (r) => <span className="v4-mono text-[12px] text-v4-muted">{r.scannedAt}</span>,
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      render: () => <V4StatusPill label={tr('Ready', '待签出')} tone="primary" />,
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Transit Sign-out', '中转按单签出')}
        subtitle={tr(
          'Scan measured transit boxes, bind carrier tracking number, and confirm dispatch',
          '扫描中转箱，绑定物流单号，确认签出'
        )}
        extra={
          <button
            type="button"
            onClick={() => navigate('/transit/list')}
            className="v4-btn-ghost"
          >
            <ArrowLeftOutlined />
            <span>{tr('Back to List', '返回列表')}</span>
          </button>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <V4KpiCard
          icon={<IconTransit size={22} />}
          value={boxes.length}
          label={tr('Scanned Boxes', '已扫描箱数')}
          tone="primary"
        />
        <V4KpiCard
          icon={<IconWarehouse size={22} />}
          value={totalPcs}
          label={tr('Total Pieces', '总件数')}
          tone="chart2"
        />
        <V4KpiCard
          icon={<IconOutbound size={22} />}
          value={`${totalWt.toFixed(1)} kg`}
          label={tr('Total Weight', '总重量')}
          tone="green"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-4 lg:sticky lg:top-4">
          <V4Card
            title={
              <span className="inline-flex items-center gap-2">
                <ScanOutlined className="text-v4-primary" />
                <span>{tr('Scan & Dispatch', '扫码签出')}</span>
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
                placeholder={tr('Scan box barcode / press Enter', '扫描箱子条码 / Enter 确认')}
                prefix={<ScanOutlined className="text-v4-primary" />}
                autoFocus
                allowClear
                className="v4-mono"
                style={{ fontSize: 15 }}
              />

              {lastStatus !== 'idle' && (
                <Alert type={alertType[lastStatus]} message={lastMsg} showIcon />
              )}

              <div className="border-t border-v4-border pt-4 space-y-3">
                <div className="text-[12px] font-semibold uppercase tracking-wide text-v4-muted">
                  {tr('Shipping Details', '物流信息')}
                </div>
                <Select
                  allowClear
                  showSearch
                  style={{ width: '100%' }}
                  placeholder={tr('Select carrier (Optional)', '选择承运商（可选）')}
                  value={courier || undefined}
                  onChange={(v) => setCourier(v ?? '')}
                >
                  {carriers.map((c) => (
                    <Option key={c} value={c}>
                      {c}
                    </Option>
                  ))}
                </Select>
                <Input
                  placeholder={tr('Tracking number (Required)', '物流单号（必填）')}
                  value={logisticsNo}
                  onChange={(e) => setLogisticsNo(e.target.value)}
                  size="large"
                  className="v4-mono"
                />
              </div>

              <div className="grid grid-cols-3 gap-2 rounded-[16px] bg-v4-elevated border border-v4-border p-3 text-center">
                <div>
                  <div className="v4-mono text-[18px] font-bold text-v4-primary">{boxes.length}</div>
                  <div className="text-[11px] text-v4-muted">{tr('Boxes', '箱数')}</div>
                </div>
                <div>
                  <div className="v4-mono text-[18px] font-bold text-v4-heading">{totalPcs}</div>
                  <div className="text-[11px] text-v4-muted">{tr('Pieces', '件数')}</div>
                </div>
                <div>
                  <div className="v4-mono text-[18px] font-bold text-v4-heading">{totalWt.toFixed(1)}</div>
                  <div className="text-[11px] text-v4-muted">kg</div>
                </div>
              </div>

              <button
                type="button"
                disabled={boxes.length === 0 || !canSignOut || submitting}
                onClick={() => void handleSubmit()}
                className="v4-btn-primary w-full h-11 text-[14px]"
              >
                <SendOutlined />
                <span>
                  {submitting
                    ? tr('Submitting...', '提交中...')
                    : tr(`Confirm Sign-out (${boxes.length})`, `确认签出 (${boxes.length} 箱)`)}
                </span>
              </button>
            </div>
          </V4Card>
        </div>

        <div className="lg:col-span-8">
          <V4Card
            title={
              <span className="inline-flex items-center gap-2.5">
                <span>{tr('Batch Boxes to Sign Out', '本批签出箱子')}</span>
                <V4StatusPill label={boxes.length} tone="primary" showDot={false} />
              </span>
            }
            extra={
              boxes.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setBoxes([]);
                    setLastStatus('idle');
                  }}
                  className="v4-btn-danger h-8 px-3 text-[12px]"
                >
                  {tr('Clear All', '清空')}
                </button>
              )
            }
          >
            {boxes.length === 0 ? (
              <div className="text-center py-16 text-v4-muted">
                <SendOutlined style={{ fontSize: 44, opacity: 0.25 }} />
                <p className="mt-3 text-[13px]">{tr('Scan a box barcode to begin', '请扫描箱子条码')}</p>
              </div>
            ) : (
              <V4DataTable
                dataSource={boxes}
                columns={columns}
                rowKey="key"
                emptyText={tr('No boxes scanned yet', '暂未扫描箱子')}
              />
            )}
          </V4Card>
        </div>
      </div>
    </div>
  );
};

export default TransitSignout;
