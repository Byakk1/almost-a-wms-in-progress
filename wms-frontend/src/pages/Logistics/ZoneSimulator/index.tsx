import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Empty,
  Input,
  InputNumber,
  Popconfirm,
  Progress,
  Select,
  Space,
  Table,
  Tag,
  Upload,
} from 'antd';
import {
  ArrowRightOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EyeOutlined,
  FileExcelOutlined,
  FireOutlined,
  RocketOutlined,
  SaveOutlined,
} from '@ant-design/icons';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { formatCustomerLabel } from '../../../utils/customerLabel';
import {
  V4Card,
  V4DataTable,
  V4PageHeader,
  V4Segmented,
  V4StatusPill,
  type V4Column,
} from '../../../components/v4';

interface CarrierOption {
  carrier: string;
  currency: string;
  origins: string[];
  activeFuelRatePct: number;
}

interface CustomerOption {
  id: string;
  code?: string;
  name: string;
}

interface SimSummary {
  sourceType: 'HISTORICAL_ORDERS' | 'CSV_UPLOAD';
  customerId?: string | null;
  customerName?: string | null;
  carrier: string;
  cardRole: 'SELL' | 'COST';
  lookbackDays: number;
  baselineOrigin: string;
  candidateOrigins: string[];
  currency: string;
  fuelRatePct: number;
  extraTransferCost: number;
  orderCount: number;
  pricedCount: number;
  unpricedCount: number;
  shiftedOrderCount: number;
  shiftedOrderPct: number;
  baselineTotalCost: number;
  optimizedTotalCost: number;
  grossSavings: number;
  netSavings: number;
  savingsPct: number;
  avgSavingsPerOrder: number;
  annualizedGrossSavings: number;
  annualizedNetSavings: number;
  roiPct: number | null;
}

interface NodeBreakdownRow {
  origin: string;
  orderCount: number;
  orderSharePct: number;
  totalWeightKg: number;
  totalFreightCost: number;
  avgFreightCost: number;
  avgZone: number | null;
  savingsContributed: number;
}

interface HeatmapRegionRow {
  regionKey: string;
  province: string;
  orderCount: number;
  orderSharePct: number;
  baselineZone: string;
  bestOrigin: string;
  bestZone: string;
  baselineCost: number;
  optimizedCost: number;
  savings: number;
  heatIntensity: number;
}

interface ZoneShiftRow {
  fromZone: string;
  toZone: string;
  orderCount: number;
  totalSavings: number;
  avgSavingsPerOrder: number;
}

interface SkuAllocationRow {
  sku: string;
  productName: string;
  totalUnits: number;
  totalOrders: number;
  splits: Array<{ origin: string; units: number; orders: number; sharePct: number }>;
}

interface SampleRouteRow {
  orderRef: string;
  destination: string;
  province: string;
  weightKg: number;
  baselineZone: string;
  baselineCost: number;
  bestOrigin: string;
  bestZone: string;
  bestCost: number;
  savings: number;
}

interface SimulationResult {
  savedReport?: SavedReportSummary | null;
  summary: SimSummary;
  nodeBreakdown: NodeBreakdownRow[];
  heatmap: HeatmapRegionRow[];
  zoneShifts: ZoneShiftRow[];
  skuAllocations: SkuAllocationRow[];
  sampleRoutes: SampleRouteRow[];
}

interface SavedReportSummary {
  id: string;
  reportNo: string;
  title: string;
  sourceType: string;
  customerName?: string | null;
  carrier: string;
  cardRole: string;
  lookbackDays: number;
  baselineOrigin: string;
  candidateOrigins: string[];
  currency: string;
  pricedCount: number;
  baselineTotalCost: number;
  optimizedTotalCost: number;
  grossSavings: number;
  netSavings: number;
  savingsPct: number;
  annualizedNetSavings: number;
  createdAt: string;
}

interface CsvOrderRow {
  orderRef?: string;
  destination: string;
  province?: string;
  weightKg: number;
  sku?: string;
  qty?: number;
}

function parseSimpleCsv(text: string): CsvOrderRow[] {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = clean
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const splitRow = (line: string): string[] => {
    const out: string[] = [];
    let cell = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else if (ch === '"') {
          inQ = false;
        } else {
          cell += ch;
        }
      } else if (ch === '"') {
        inQ = true;
      } else if (ch === ',') {
        out.push(cell.trim());
        cell = '';
      } else {
        cell += ch;
      }
    }
    out.push(cell.trim());
    return out;
  };

  const headers = splitRow(lines[0]).map((h) => h.toLowerCase());
  const idxOf = (hints: string[]) => {
    for (const h of hints) {
      const i = headers.findIndex((col) => col === h || col.includes(h));
      if (i >= 0) return i;
    }
    return -1;
  };

  const iRef = idxOf(['order_no', 'orderref', 'order', 'ref', '订单号']);
  const iZip = idxOf(['zip', 'postal', 'postcode', 'destination', '邮编']);
  const iProv = idxOf(['province', 'state', 'region', '省', '州']);
  const iWt = idxOf(['weight_kg', 'weight', 'wt', '重量']);
  const iSku = idxOf(['sku', 'msku', 'item']);
  const iQty = idxOf(['qty', 'quantity', '件数', '数量']);

  if (iZip < 0) return [];

  const out: CsvOrderRow[] = [];
  for (let r = 1; r < lines.length; r++) {
    const cols = splitRow(lines[r]);
    const destination = (cols[iZip] ?? '').trim();
    if (!destination) continue;
    const rawWt = iWt >= 0 ? Number(String(cols[iWt] ?? '').replace(/[^0-9.]/g, '')) : 1;
    const rawQty = iQty >= 0 ? Number(String(cols[iQty] ?? '').replace(/[^0-9]/g, '')) : 1;
    out.push({
      orderRef: iRef >= 0 && cols[iRef] ? cols[iRef] : `CSV-${r}`,
      destination,
      province: iProv >= 0 ? cols[iProv] || undefined : undefined,
      weightKg: Number.isFinite(rawWt) && rawWt > 0 ? rawWt : 1,
      sku: iSku >= 0 && cols[iSku] ? cols[iSku] : undefined,
      qty: Number.isFinite(rawQty) && rawQty >= 1 ? Math.round(rawQty) : 1,
    });
  }
  return out;
}

const NODE_COLORS = ['#2563EB', '#10B981', '#F59E0B', '#8B5CF6', '#EC4899', '#06B6D4'];

const ZoneSimulatorPage: React.FC = () => {
  const { tr } = useI18n();
  const [activeTab, setActiveTab] = useState<'simulator' | 'reports'>('simulator');

  const [carriers, setCarriers] = useState<CarrierOption[]>([]);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [reports, setReports] = useState<SavedReportSummary[]>([]);
  const [loadingReports, setLoadingReports] = useState(false);

  // Simulator controls
  const [sourceType, setSourceType] = useState<'HISTORICAL_ORDERS' | 'CSV_UPLOAD'>('HISTORICAL_ORDERS');
  const [carrier, setCarrier] = useState<string>('');
  const [cardRole, setCardRole] = useState<'SELL' | 'COST'>('SELL');
  const [customerId, setCustomerId] = useState<string | undefined>();
  const [lookbackDays, setLookbackDays] = useState<number>(90);
  const [baselineOrigin, setBaselineOrigin] = useState<string>('');
  const [candidateOrigins, setCandidateOrigins] = useState<string[]>([]);
  const [fuelRatePct, setFuelRatePct] = useState<number>(0);
  const [extraTransferCost, setExtraTransferCost] = useState<number>(0);
  const [reportTitle, setReportTitle] = useState<string>('');
  const [csvOrders, setCsvOrders] = useState<CsvOrderRow[]>([]);
  const [csvFileName, setCsvFileName] = useState<string>('');

  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SimulationResult | null>(null);
  const [detailTab, setDetailTab] = useState<'heatmap' | 'sku' | 'zones' | 'routes'>('heatmap');

  const loadOptions = useCallback(async () => {
    try {
      const [optRes, custRes]: any[] = await Promise.all([
        request.get('/zone-simulator/options'),
        request.get('/customers', { params: { pageSize: 200 } }),
      ]);
      const cList: CarrierOption[] = optRes?.data?.carriers ?? [];
      setCarriers(cList);
      setCustomers(custRes?.data ?? []);
      if (cList.length > 0 && !carrier) {
        const multi = cList.find((c) => c.origins.length >= 2) ?? cList[0];
        setCarrier(multi.carrier);
        setFuelRatePct(multi.activeFuelRatePct ?? 0);
        if (multi.origins.length > 0) {
          setBaselineOrigin(multi.origins[0]);
          setCandidateOrigins(multi.origins.slice(0, Math.min(3, multi.origins.length)));
        }
      }
    } catch {
      // request interceptor surfaces errors
    }
  }, [carrier]);

  const loadReports = useCallback(async () => {
    setLoadingReports(true);
    try {
      const res: any = await request.get('/zone-simulator/reports', { params: { page: 1, pageSize: 50 } });
      setReports(Array.isArray(res?.data) ? res.data : []);
    } catch {
      // request interceptor surfaces errors
    } finally {
      setLoadingReports(false);
    }
  }, []);

  useEffect(() => {
    void loadOptions();
    void loadReports();
  }, [loadOptions, loadReports]);

  const selectedCarrierOpt = useMemo(
    () => carriers.find((c) => c.carrier === carrier) ?? null,
    [carriers, carrier],
  );

  const handleCarrierChange = (nextCarrier: string) => {
    setCarrier(nextCarrier);
    const opt = carriers.find((c) => c.carrier === nextCarrier);
    if (opt) {
      setFuelRatePct(opt.activeFuelRatePct ?? 0);
      setBaselineOrigin(opt.origins[0] ?? '');
      setCandidateOrigins(opt.origins.slice(0, Math.min(3, opt.origins.length)));
    } else {
      setBaselineOrigin('');
      setCandidateOrigins([]);
    }
  };

  const handleLoadSampleCsv = () => {
    const sample = [
      'order_no,destination,province,weight_kg,sku,qty',
      'SHP-1001,V6V 1A1,BC,1.8,SKU-CHAIR-01,1',
      'SHP-1002,V5K 0A1,BC,2.2,SKU-LAMP-02,2',
      'SHP-1003,T2P 1J9,AB,1.5,SKU-CHAIR-01,1',
      'SHP-1004,M5V 2T6,ON,2.4,SKU-CHAIR-01,1',
      'SHP-1005,M4W 1A8,ON,1.9,SKU-LAMP-02,1',
      'SHP-1006,L4B 1B4,ON,3.1,SKU-CHAIR-01,2',
      'SHP-1007,H3B 2Y5,QC,2.0,SKU-LAMP-02,1',
      'SHP-1008,K1P 1J1,ON,1.6,SKU-DESK-03,1',
      'SHP-1009,M5H 2N2,ON,2.8,SKU-DESK-03,1',
      'SHP-1010,V6B 3K9,BC,1.2,SKU-DESK-03,1',
    ].join('\n');
    const rows = parseSimpleCsv(sample);
    setCsvOrders(rows);
    setCsvFileName('demo-ca-east-west-orders.csv');
    message.success(tr(`Loaded ${rows.length} sample orders`, `已加载 ${rows.length} 条北美东西部演示订单样本`));
  };

  const runSimulation = async (saveReport: boolean) => {
    if (!carrier) {
      message.warning(tr('Please select an active shipping carrier', '请先选择承运商'));
      return;
    }
    if (!baselineOrigin || candidateOrigins.length < 2) {
      message.warning(
        tr(
          'Select 1 baseline warehouse and at least 2 candidate origins',
          '请选择 1 个基准单仓和至少 2 个目标分仓节点',
        ),
      );
      return;
    }
    if (sourceType === 'CSV_UPLOAD' && csvOrders.length === 0) {
      message.warning(tr('Please upload an order CSV or load sample data', '请先上传订单 CSV 或加载演示样本'));
      return;
    }

    setRunning(true);
    try {
      const res: any = await request.post('/zone-simulator/simulate', {
        sourceType,
        title: reportTitle.trim() || undefined,
        customerId: customerId || undefined,
        carrier,
        cardRole,
        lookbackDays,
        baselineOrigin,
        candidateOrigins,
        fuelRatePctOverride: fuelRatePct,
        extraTransferCost,
        saveReport,
        ...(sourceType === 'CSV_UPLOAD' ? { orders: csvOrders } : {}),
      });
      const data: SimulationResult = res?.data;
      setResult(data);
      if (saveReport && data?.savedReport) {
        message.success(
          tr(
            `Saved simulation report ${data.savedReport.reportNo}`,
            `测算方案 ${data.savedReport.reportNo} 已保存归档`,
          ),
        );
        void loadReports();
      } else {
        message.success(
          tr(
            `Simulated ${data?.summary.pricedCount ?? 0} orders — est. annual net savings ${data?.summary.annualizedNetSavings?.toFixed(2) ?? 0} ${data?.summary.currency ?? ''}`,
            `试算完成（有效订单 ${data?.summary.pricedCount ?? 0} 单），预计年化净省运费 ${data?.summary.annualizedNetSavings?.toFixed(2) ?? 0} ${data?.summary.currency ?? ''}`,
          ),
        );
      }
    } catch {
      // request interceptor surfaces errors
    } finally {
      setRunning(false);
    }
  };

  const openSavedReport = async (id: string) => {
    try {
      const res: any = await request.get(`/zone-simulator/reports/${id}`);
      const d = res?.data;
      if (d?.summary) {
        setResult(d);
        setActiveTab('simulator');
      }
    } catch {
      // request interceptor surfaces errors
    }
  };

  const deleteSavedReport = async (id: string) => {
    try {
      await request.delete(`/zone-simulator/reports/${id}`);
      message.success(tr('Report deleted', '测算方案已删除'));
      void loadReports();
    } catch {
      // request interceptor surfaces errors
    }
  };

  const exportSkuSplitCsv = () => {
    if (!result || result.skuAllocations.length === 0) {
      message.warning(tr('No SKU allocation data to export', '当前试算数据不包含 SKU 明细，无法导出'));
      return;
    }
    const origins = result.summary.candidateOrigins;
    const headers = [
      'SKU',
      'Product Name',
      'Total Units',
      'Total Orders',
      ...origins.flatMap((o) => [`${o} Units`, `${o} Share (%)`]),
    ];
    const rows = result.skuAllocations.map((sk) => [
      sk.sku,
      `"${(sk.productName || '').replace(/"/g, '""')}"`,
      sk.totalUnits,
      sk.totalOrders,
      ...origins.flatMap((o) => {
        const sp = sk.splits.find((s) => s.origin === o);
        return [sp?.units ?? 0, sp?.sharePct ?? 0];
      }),
    ]);
    const csv = '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sku-split-allocation-${result.summary.carrier}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    message.success(tr('Exported SKU split allocation CSV', '已导出 SKU 多仓备货配比 CSV'));
  };

  const reportColumns: V4Column<SavedReportSummary>[] = [
    {
      key: 'reportNo',
      title: tr('Report #', '方案编号'),
      width: 165,
      mono: true,
      render: (r) => <span className="v4-mono font-semibold text-v4-ink">{r.reportNo}</span>,
    },
    {
      key: 'title',
      title: tr('Scenario Title', '测算方案名称'),
      render: (r) => (
        <div>
          <div className="font-medium text-v4-ink">{r.title}</div>
          <div className="text-[11px] text-v4-muted">
            {r.carrier} · {r.baselineOrigin} → {r.candidateOrigins.join(' + ')} · {r.pricedCount}{' '}
            {tr('orders', '单')} ({r.lookbackDays}d)
          </div>
        </div>
      ),
    },
    {
      key: 'savings',
      title: tr('Period Net Savings', '周期净省运费'),
      width: 150,
      align: 'right',
      mono: true,
      render: (r) => (
        <span className={r.netSavings > 0 ? 'text-emerald-600 font-bold' : 'text-v4-muted'}>
          {r.netSavings.toFixed(2)} {r.currency} ({r.savingsPct}%)
        </span>
      ),
    },
    {
      key: 'annual',
      title: tr('Annualized Savings', '预计年化净省'),
      width: 155,
      align: 'right',
      mono: true,
      render: (r) => (
        <span className="v4-mono font-bold text-v4-primary">
          {r.annualizedNetSavings.toFixed(2)} {r.currency}/yr
        </span>
      ),
    },
    {
      key: 'createdAt',
      title: tr('Created', '保存时间'),
      width: 150,
      mono: true,
      render: (r) => String(r.createdAt).replace('T', ' ').slice(0, 16),
    },
    {
      key: 'actions',
      title: tr('Actions', '操作'),
      width: 150,
      render: (r) => (
        <Space size={4}>
          <Button size="small" type="primary" ghost icon={<EyeOutlined />} onClick={() => void openSavedReport(r.id)}>
            {tr('Open', '查看')}
          </Button>
          <Popconfirm
            title={tr(`Delete report ${r.reportNo}?`, `确认删除测算方案 ${r.reportNo}？`)}
            onConfirm={() => void deleteSavedReport(r.id)}
          >
            <Button size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const cur = result?.summary.currency ?? 'CAD';

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Multi-Node Zone Skipping Simulator', '多仓智能分仓试算器 (Zone Skipping)')}
        subtitle={tr(
          'Simulate 2+ warehouse combinations against real ShippingZone rate cards, visualize destination heatmaps, and export SKU-level split replenishment ratios',
          '基于真实运费价卡与 ShippingZone 分区表，模拟多仓分仓降区省费与年化 ROI，输出邮编热力矩阵与 SKU 备货配比表（老客补货 + 售前招商核武器）',
        )}
        extra={
          <V4Segmented
            value={activeTab}
            onChange={(v) => setActiveTab(v as 'simulator' | 'reports')}
            options={[
              { value: 'simulator', label: tr('Simulator & Report', '多仓试算工作台') },
              { value: 'reports', label: tr(`Saved Scenarios (${reports.length})`, `历史方案库 (${reports.length})`) },
            ]}
          />
        }
      />

      {activeTab === 'reports' ? (
        <V4Card title={tr('Saved Presales & Replenishment Simulation Snapshots', '已保存的售前/补货分仓测算方案')}>
          <V4DataTable
            rowKey="id"
            columns={reportColumns}
            dataSource={reports}
            loading={loadingReports}
            emptyText={tr('No saved simulation reports yet', '暂无已保存的分仓测算方案')}
          />
        </V4Card>
      ) : (
        <div className="space-y-5">
          {/* Configuration Card */}
          <V4Card
            title={tr('Simulation Parameters', '分仓试算参数配置')}
            extra={
              <V4Segmented
                value={sourceType}
                onChange={(v) => setSourceType(v as 'HISTORICAL_ORDERS' | 'CSV_UPLOAD')}
                options={[
                  { value: 'HISTORICAL_ORDERS', label: tr('Historical WMS Orders', '拉取系统历史出库单') },
                  { value: 'CSV_UPLOAD', label: tr('Prospect CSV Upload', '上传新客订单 CSV') },
                ]}
              />
            }
          >
            {carriers.length === 0 && (
              <Alert
                type="warning"
                showIcon
                className="mb-4"
                message={tr(
                  'No ACTIVE SHIPPING rate cards found. Create & activate a multi-origin shipping rate card in Settings > Rate Cards first.',
                  '尚未检测到已启用的运费价卡（SHIPPING）。请先在「财务 > 价卡管理」中配置含多发货仓（origin）分区的运费价卡。',
                )}
              />
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <div className="text-xs text-v4-muted mb-1">{tr('Carrier *', '测算承运商 *')}</div>
                <Select
                  style={{ width: '100%' }}
                  value={carrier || undefined}
                  onChange={handleCarrierChange}
                  placeholder={tr('Select carrier', '选择已配置价卡的承运商')}
                  options={carriers.map((c) => ({
                    value: c.carrier,
                    label: `${c.carrier} (${c.origins.length} ${tr('origins', '个发货仓')})`,
                  }))}
                />
              </div>

              <div>
                <div className="text-xs text-v4-muted mb-1">{tr('Rate Card Role', '测算价卡口径')}</div>
                <Select
                  style={{ width: '100%' }}
                  value={cardRole}
                  onChange={setCardRole}
                  options={[
                    { value: 'SELL', label: tr('SELL (Customer Quote — Presales)', 'SELL 货主报价卡（给卖家看省费）') },
                    { value: 'COST', label: tr('COST (Carrier Cost — Warehouse P&L)', 'COST 物流底价卡（核算仓库降本）') },
                  ]}
                />
              </div>

              <div>
                <div className="text-xs text-v4-muted mb-1">
                  {tr('Customer (Optional)', '关联货主（可选，按专属价卡/历史单）')}
                </div>
                <Select
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  style={{ width: '100%' }}
                  value={customerId}
                  onChange={setCustomerId}
                  placeholder={tr('All customers / Default card', '全部货主 / 默认公开价卡')}
                  options={customers.map((c) => ({
                    value: c.id,
                    label: formatCustomerLabel(c),
                  }))}
                />
              </div>

              <div>
                <div className="text-xs text-v4-muted mb-1">
                  {tr('Order Window (for annualization)', '统计周期（用于年化折算）')}
                </div>
                <Select
                  style={{ width: '100%' }}
                  value={lookbackDays}
                  onChange={setLookbackDays}
                  options={[
                    { value: 30, label: tr('Last 30 Days', '近 30 天') },
                    { value: 60, label: tr('Last 60 Days', '近 60 天') },
                    { value: 90, label: tr('Last 90 Days (Recommended)', '近 90 天（推荐）') },
                    { value: 180, label: tr('Last 180 Days', '近 180 天') },
                  ]}
                />
              </div>

              <div>
                <div className="text-xs text-v4-muted mb-1">{tr('Baseline Single Origin *', '基准单仓（现状只发单仓）*')}</div>
                <Select
                  style={{ width: '100%' }}
                  value={baselineOrigin || undefined}
                  onChange={setBaselineOrigin}
                  placeholder={tr('e.g. Vancouver / LAX', '选择基准发货仓')}
                  options={(selectedCarrierOpt?.origins ?? []).map((o) => ({ value: o, label: o }))}
                />
              </div>

              <div className="md:col-span-2">
                <div className="text-xs text-v4-muted mb-1">
                  {tr('Target Multi-Node Warehouse Set (2+ origins) *', '目标多仓组合（可任选 2 仓、3 仓及以上）*')}
                </div>
                <Select
                  mode="multiple"
                  style={{ width: '100%' }}
                  value={candidateOrigins}
                  onChange={setCandidateOrigins}
                  placeholder={tr('Select 2+ warehouse origins', '勾选参与最优路由的多个仓节点')}
                  options={(selectedCarrierOpt?.origins ?? []).map((o) => ({ value: o, label: o }))}
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <div className="text-xs text-v4-muted mb-1">{tr('Fuel %', '燃油附加 %')}</div>
                  <InputNumber
                    min={0}
                    max={100}
                    precision={2}
                    style={{ width: '100%' }}
                    value={fuelRatePct}
                    onChange={(v) => setFuelRatePct(Number(v ?? 0))}
                  />
                </div>
                <div>
                  <div className="text-xs text-v4-muted mb-1">{tr('Split Transfer Cost', '额外头程分拨费')}</div>
                  <InputNumber
                    min={0}
                    precision={2}
                    style={{ width: '100%' }}
                    value={extraTransferCost}
                    onChange={(v) => setExtraTransferCost(Number(v ?? 0))}
                  />
                </div>
              </div>
            </div>

            {sourceType === 'CSV_UPLOAD' && (
              <div className="mt-4 rounded-[12px] bg-v4-elevated border border-v4-border p-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-v4-heading">
                    {tr('Prospect Order History CSV (Shopify / Amazon export)', '潜在大卖家历史订单 CSV（支持 Shopify / Amazon 导出表）')}
                  </div>
                  <div className="text-[11px] text-v4-muted">
                    {tr(
                      'Columns recognized automatically: destination/zip (required), weight_kg, province/state, sku, qty, order_no',
                      '自动识别表头：邮编 destination/zip（必填）、重量 weight_kg、省州 province/state、sku、qty、order_no',
                    )}
                  </div>
                </div>
                <Space wrap>
                  <Upload
                    accept=".csv,text/csv"
                    showUploadList={false}
                    beforeUpload={(file) => {
                      const reader = new FileReader();
                      reader.onload = (ev) => {
                        const rows = parseSimpleCsv(String(ev.target?.result ?? ''));
                        if (rows.length === 0) {
                          message.error(tr('Could not find zip/destination column in CSV', '未在 CSV 中识别到邮编列（zip/postal/destination）'));
                          return;
                        }
                        setCsvOrders(rows);
                        setCsvFileName(file.name);
                        message.success(tr(`Parsed ${rows.length} orders`, `已解析 ${rows.length} 条订单`));
                      };
                      reader.readAsText(file);
                      return false;
                    }}
                  >
                    <Button icon={<FileExcelOutlined />}>{tr('Upload Order CSV', '上传订单 CSV')}</Button>
                  </Upload>
                  <Button type="link" onClick={handleLoadSampleCsv}>
                    {tr('Load Sample CSV', '加载北美东西部演示样本')}
                  </Button>
                  {csvFileName && (
                    <Tag color="blue">
                      {csvFileName} ({csvOrders.length} {tr('orders', '单')})
                    </Tag>
                  )}
                </Space>
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-v4-border">
              <Input
                style={{ maxWidth: 380 }}
                value={reportTitle}
                onChange={(e) => setReportTitle(e.target.value)}
                placeholder={tr('Optional scenario title for saving...', '可选：输入方案名称（用于归档给大卖家展示）')}
              />
              <Space wrap>
                <Button
                  type="primary"
                  size="large"
                  icon={<RocketOutlined />}
                  loading={running}
                  onClick={() => void runSimulation(false)}
                >
                  {tr('Run Multi-Node Simulation', '运行多仓省费试算')}
                </Button>
                <Button
                  size="large"
                  icon={<SaveOutlined />}
                  loading={running}
                  onClick={() => void runSimulation(true)}
                >
                  {tr('Run & Save Snapshot', '试算并保存方案快照')}
                </Button>
              </Space>
            </div>
          </V4Card>

          {/* Simulation Result Dashboard */}
          {!result ? (
            <V4Card>
              <div className="py-12">
                <Empty
                  description={tr(
                    'Select a carrier, baseline warehouse, and 2+ candidate nodes, then run the simulation to view Zone Skipping savings & SKU split ratios',
                    '选择承运商、基准单仓与目标多仓组合后点击「运行多仓省费试算」，即可生成邮编热力图与 SKU 备货配比报告',
                  )}
                />
              </div>
            </V4Card>
          ) : (
            <div className="space-y-5">
              {result.summary.unpricedCount > 0 && (
                <Alert
                  type="warning"
                  showIcon
                  message={tr(
                    `${result.summary.unpricedCount} of ${result.summary.orderCount} orders could not be matched to a shipping zone or weight tier and were excluded from totals.`,
                    `共 ${result.summary.orderCount} 单中有 ${result.summary.unpricedCount} 单未匹配到邮编分区或重量档位，已从统计中剔除（有效计价 ${result.summary.pricedCount} 单）。`,
                  )}
                />
              )}

              {/* Executive KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
                <V4Card>
                  <div className="text-[11px] text-v4-muted">
                    {tr(`Baseline (${result.summary.baselineOrigin})`, `基准单仓 (${result.summary.baselineOrigin})`)}
                  </div>
                  <div className="mt-1 v4-mono text-xl font-bold text-v4-heading">
                    {result.summary.baselineTotalCost.toFixed(2)} {cur}
                  </div>
                  <div className="text-[11px] text-v4-muted mt-0.5">
                    {result.summary.pricedCount} {tr('orders', '单')} · {result.summary.fuelRatePct}% {tr('fuel', '燃油')}
                  </div>
                </V4Card>

                <V4Card>
                  <div className="text-[11px] text-v4-muted">{tr('Multi-Node Optimal', '多仓最优总运费')}</div>
                  <div className="mt-1 v4-mono text-xl font-bold text-v4-primary">
                    {result.summary.optimizedTotalCost.toFixed(2)} {cur}
                  </div>
                  <div className="text-[11px] text-v4-muted mt-0.5">
                    {result.summary.candidateOrigins.join(' + ')}
                  </div>
                </V4Card>

                <V4Card>
                  <div className="text-[11px] text-v4-muted">{tr('Freight Savings', '周期毛省运费')}</div>
                  <div className="mt-1 v4-mono text-xl font-bold text-emerald-600">
                    -{result.summary.grossSavings.toFixed(2)} {cur}
                  </div>
                  <div className="text-[11px] text-emerald-600 font-semibold mt-0.5">
                    {result.summary.savingsPct}% {tr('reduction', '降幅')} · {result.summary.avgSavingsPerOrder.toFixed(2)}/{tr('order', '单')}
                  </div>
                </V4Card>

                <V4Card>
                  <div className="text-[11px] text-v4-muted">{tr('Net Savings (After Transfer)', '扣分拨后净省')}</div>
                  <div
                    className={`mt-1 v4-mono text-xl font-bold ${
                      result.summary.netSavings >= 0 ? 'text-emerald-600' : 'text-red-500'
                    }`}
                  >
                    {result.summary.netSavings >= 0 ? '+' : ''}
                    {result.summary.netSavings.toFixed(2)} {cur}
                  </div>
                  <div className="text-[11px] text-v4-muted mt-0.5">
                    {result.summary.roiPct !== null
                      ? `ROI ${result.summary.roiPct}%`
                      : tr('No transfer cost deducted', '未扣额外分拨费')}
                  </div>
                </V4Card>

                <V4Card>
                  <div className="text-[11px] text-v4-muted">{tr('Annualized Net Savings', '年化预计净省费')}</div>
                  <div className="mt-1 v4-mono text-xl font-bold text-v4-primary">
                    {result.summary.annualizedNetSavings.toFixed(0)} {cur}
                  </div>
                  <div className="text-[11px] text-v4-muted mt-0.5">
                    {tr(`Extrapolated from ${result.summary.lookbackDays}d`, `按 ${result.summary.lookbackDays} 天年化折算`)}
                  </div>
                </V4Card>

                <V4Card>
                  <div className="text-[11px] text-v4-muted">{tr('Shifted Orders', '跨仓分流单量')}</div>
                  <div className="mt-1 v4-mono text-xl font-bold text-v4-ink">
                    {result.summary.shiftedOrderCount} ({result.summary.shiftedOrderPct}%)
                  </div>
                  <div className="text-[11px] text-v4-muted mt-0.5">
                    {tr('Re-routed to closer node', '改由更近仓履约')}
                  </div>
                </V4Card>
              </div>

              {/* Multi-Node Split Share Visual Bar + Breakdown */}
              <V4Card title={tr('Optimal Warehouse Split & Cost Breakdown', '最优多仓分流占比与成本拆解')}>
                <div className="mb-4">
                  <div className="flex h-6 w-full overflow-hidden rounded-full border border-v4-border">
                    {result.nodeBreakdown.map((n, idx) => (
                      <div
                        key={n.origin}
                        style={{
                          width: `${Math.max(n.orderSharePct, n.orderCount > 0 ? 4 : 0)}%`,
                          backgroundColor: NODE_COLORS[idx % NODE_COLORS.length],
                        }}
                        className="flex items-center justify-center text-[11px] font-bold text-white truncate px-2"
                        title={`${n.origin}: ${n.orderSharePct}%`}
                      >
                        {n.orderSharePct >= 10 ? `${n.origin} ${n.orderSharePct}%` : ''}
                      </div>
                    ))}
                  </div>
                </div>
                <Table<NodeBreakdownRow>
                  rowKey="origin"
                  size="small"
                  pagination={false}
                  dataSource={result.nodeBreakdown}
                  columns={[
                    {
                      title: tr('Warehouse Origin', '发货仓节点'),
                      dataIndex: 'origin',
                      render: (v: string, _, idx) => (
                        <Space>
                          <span
                            className="inline-block w-2.5 h-2.5 rounded-full"
                            style={{ backgroundColor: NODE_COLORS[idx % NODE_COLORS.length] }}
                          />
                          <span className="font-semibold text-v4-ink">{v}</span>
                          {v === result.summary.baselineOrigin && <Tag>{tr('Baseline', '基准仓')}</Tag>}
                        </Space>
                      ),
                    },
                    { title: tr('Orders', '分流单量'), dataIndex: 'orderCount', align: 'right' as const },
                    {
                      title: tr('Split Share', '备货建议占比'),
                      dataIndex: 'orderSharePct',
                      width: 180,
                      render: (pct: number) => <Progress percent={pct} size="small" />,
                    },
                    {
                      title: tr('Weight (kg)', '总重 (kg)'),
                      dataIndex: 'totalWeightKg',
                      align: 'right' as const,
                      render: (v: number) => <span className="v4-mono">{v.toFixed(1)}</span>,
                    },
                    {
                      title: tr('Avg Freight', '单票均价'),
                      dataIndex: 'avgFreightCost',
                      align: 'right' as const,
                      render: (v: number) => <span className="v4-mono">{v.toFixed(2)} {cur}</span>,
                    },
                    {
                      title: tr('Savings Contributed', '贡献省费'),
                      dataIndex: 'savingsContributed',
                      align: 'right' as const,
                      render: (v: number) => (
                        <span className="v4-mono font-bold text-emerald-600">
                          {v > 0 ? `+${v.toFixed(2)} ${cur}` : '0.00'}
                        </span>
                      ),
                    },
                  ]}
                />
              </V4Card>

              {/* Deep-Dive Tabs: Postcode Heatmap / SKU Split / Zone Shifts / Sample Routes */}
              <V4Card
                title={tr('Zone Skipping Analytics & Actionable Split Plan', '邮编热力矩阵、降区迁移与 SKU 备货配比')}
                extra={
                  <Space wrap>
                    <V4Segmented
                      value={detailTab}
                      onChange={(v) => setDetailTab(v as 'heatmap' | 'sku' | 'zones' | 'routes')}
                      options={[
                        { value: 'heatmap', label: tr('Postcode Heatmap', '邮编热力矩阵') },
                        { value: 'sku', label: tr(`SKU Split (${result.skuAllocations.length})`, `SKU 备货配比 (${result.skuAllocations.length})`) },
                        { value: 'zones', label: tr('Zone Shifts', '降区迁移') },
                        { value: 'routes', label: tr('Order Samples', '逐单路由明细') },
                      ]}
                    />
                    {detailTab === 'sku' && result.skuAllocations.length > 0 && (
                      <Button type="primary" icon={<DownloadOutlined />} onClick={exportSkuSplitCsv}>
                        {tr('Export SKU Split CSV', '导出 SKU 备货配比 CSV')}
                      </Button>
                    )}
                  </Space>
                }
              >
                {detailTab === 'heatmap' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5">
                      {result.heatmap.slice(0, 15).map((h) => {
                        const bgAlpha = 0.08 + (h.heatIntensity / 100) * 0.28;
                        return (
                          <div
                            key={h.regionKey}
                            className="rounded-[12px] border border-v4-border p-3"
                            style={{ backgroundColor: `rgba(37, 99, 235, ${bgAlpha.toFixed(2)})` }}
                          >
                            <div className="flex items-center justify-between">
                              <span className="v4-mono font-bold text-v4-heading text-sm">
                                <FireOutlined className="mr-1 text-orange-500" />
                                {h.regionKey}*
                              </span>
                              <Tag style={{ margin: 0 }}>{h.province}</Tag>
                            </div>
                            <div className="mt-1.5 text-xs text-v4-ink font-semibold">
                              {h.orderCount} {tr('orders', '单')} ({h.orderSharePct}%)
                            </div>
                            <div className="mt-1 text-[11px] text-v4-muted">
                              {tr('Best', '最优')}: <strong className="text-v4-ink">{h.bestOrigin}</strong> (Z{h.baselineZone}→Z{h.bestZone})
                            </div>
                            <div className="mt-0.5 v4-mono text-[11px] font-bold text-emerald-700">
                              {tr('Save', '省')} {h.savings.toFixed(2)} {cur}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <Table<HeatmapRegionRow>
                      rowKey="regionKey"
                      size="small"
                      pagination={{ pageSize: 10 }}
                      dataSource={result.heatmap}
                      columns={[
                        { title: tr('Postal Prefix', '邮编前缀'), dataIndex: 'regionKey', render: (v: string) => <span className="v4-mono font-bold">{v}*</span> },
                        { title: tr('Province/State', '省/州'), dataIndex: 'province' },
                        { title: tr('Orders', '订单数'), dataIndex: 'orderCount', align: 'right' as const },
                        { title: tr('Share', '占比'), dataIndex: 'orderSharePct', align: 'right' as const, render: (v: number) => `${v}%` },
                        {
                          title: tr('Zone Shift', '分区变化'),
                          render: (_: unknown, r: HeatmapRegionRow) => (
                            <span className="v4-mono text-xs">
                              {r.baselineZone} <ArrowRightOutlined /> <strong>{r.bestZone}</strong>
                            </span>
                          ),
                        },
                        { title: tr('Recommended Node', '推荐发货仓'), dataIndex: 'bestOrigin', render: (v: string) => <V4StatusPill label={v} tone="primary" /> },
                        {
                          title: tr('Savings', '区域省费'),
                          dataIndex: 'savings',
                          align: 'right' as const,
                          render: (v: number) => <span className="v4-mono font-bold text-emerald-600">+{v.toFixed(2)} {cur}</span>,
                        },
                      ]}
                    />
                  </div>
                )}

                {detailTab === 'sku' && (
                  result.skuAllocations.length === 0 ? (
                    <Empty description={tr('Orders in this simulation did not include SKU line items', '本次试算样本未携带 SKU 明细，请使用含 SKU 列的订单数据')} />
                  ) : (
                    <Table<SkuAllocationRow>
                      rowKey="sku"
                      size="small"
                      pagination={{ pageSize: 15 }}
                      dataSource={result.skuAllocations}
                      columns={[
                        {
                          title: 'SKU',
                          dataIndex: 'sku',
                          render: (v: string, r: SkuAllocationRow) => (
                            <div>
                              <div className="v4-mono font-semibold text-v4-ink">{v}</div>
                              {r.productName && r.productName !== v && (
                                <div className="text-[11px] text-v4-muted">{r.productName}</div>
                              )}
                            </div>
                          ),
                        },
                        { title: tr('Total Units', '总销量件数'), dataIndex: 'totalUnits', align: 'right' as const },
                        ...result.summary.candidateOrigins.map((orig) => ({
                          title: `${orig} ${tr('Replenish', '备货建议')}`,
                          key: orig,
                          render: (_: unknown, r: SkuAllocationRow) => {
                            const sp = r.splits.find((s) => s.origin === orig);
                            return (
                              <span className="v4-mono text-xs">
                                <strong>{sp?.sharePct ?? 0}%</strong> ({sp?.units ?? 0} {tr('pcs', '件')})
                              </span>
                            );
                          },
                        })),
                      ]}
                    />
                  )
                )}

                {detailTab === 'zones' && (
                  <Table<ZoneShiftRow>
                    rowKey={(r) => `${r.fromZone}-${r.toZone}`}
                    size="small"
                    pagination={false}
                    dataSource={result.zoneShifts}
                    columns={[
                      {
                        title: tr('Zone Downgrade Path', '跨区降级路径'),
                        render: (_: unknown, r: ZoneShiftRow) => (
                          <span className="v4-mono font-semibold">
                            <Tag color="red">Zone {r.fromZone}</Tag>
                            <ArrowRightOutlined className="mx-1" />
                            <Tag color="green">Zone {r.toZone}</Tag>
                          </span>
                        ),
                      },
                      { title: tr('Orders Benefited', '受益订单数'), dataIndex: 'orderCount', align: 'right' as const },
                      {
                        title: tr('Avg Savings / Order', '单票均省'),
                        dataIndex: 'avgSavingsPerOrder',
                        align: 'right' as const,
                        render: (v: number) => <span className="v4-mono">{v.toFixed(2)} {cur}</span>,
                      },
                      {
                        title: tr('Total Savings', '降区总省费'),
                        dataIndex: 'totalSavings',
                        align: 'right' as const,
                        render: (v: number) => <span className="v4-mono font-bold text-emerald-600">+{v.toFixed(2)} {cur}</span>,
                      },
                    ]}
                  />
                )}

                {detailTab === 'routes' && (
                  <Table<SampleRouteRow>
                    rowKey={(r, idx) => `${r.orderRef}-${idx}`}
                    size="small"
                    pagination={{ pageSize: 15 }}
                    dataSource={result.sampleRoutes}
                    columns={[
                      { title: tr('Order #', '订单号'), dataIndex: 'orderRef', render: (v: string) => <span className="v4-mono text-xs">{v}</span> },
                      { title: tr('Destination', '收件邮编'), dataIndex: 'destination', render: (v: string, r: SampleRouteRow) => <span className="v4-mono text-xs">{v} ({r.province})</span> },
                      { title: tr('Wt (kg)', '重量'), dataIndex: 'weightKg', align: 'right' as const },
                      { title: tr('Baseline', '基准单仓'), render: (_: unknown, r: SampleRouteRow) => <span className="v4-mono text-xs">Z{r.baselineZone} · {r.baselineCost.toFixed(2)}</span> },
                      { title: tr('Optimal Node', '最优路由'), render: (_: unknown, r: SampleRouteRow) => <span className="v4-mono text-xs font-semibold text-v4-primary">{r.bestOrigin} (Z{r.bestZone}) · {r.bestCost.toFixed(2)}</span> },
                      {
                        title: tr('Saved', '单票省费'),
                        dataIndex: 'savings',
                        align: 'right' as const,
                        render: (v: number) => (
                          <span className={`v4-mono text-xs font-bold ${v > 0 ? 'text-emerald-600' : 'text-v4-muted'}`}>
                            {v > 0 ? `+${v.toFixed(2)}` : '0.00'}
                          </span>
                        ),
                      },
                    ]}
                  />
                )}
              </V4Card>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ZoneSimulatorPage;
