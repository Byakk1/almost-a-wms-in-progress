import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Upload,
} from 'antd';
import {
  CheckCircleOutlined,
  DollarOutlined,
  FileExcelOutlined,
  LockOutlined,
  UploadOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  V4Card,
  V4DataTable,
  V4FilterBar,
  V4PageHeader,
  V4Segmented,
  V4StatusPill,
  type V4Column,
  type V4Tone,
} from '../../../components/v4';

type AuditFlag =
  | 'OK'
  | 'DIM_JUMP'
  | 'EXTRA_SURCHARGE'
  | 'NEGATIVE_MARGIN'
  | 'CARRIER_OVERBILL'
  | 'GHOST_TRACKING'
  | 'BYOA_SKIP';

interface ImportBatchSummary {
  id: string;
  importNo: string;
  carrier: string;
  billingPeriod: string;
  fileName: string;
  currency: string;
  totalRows: number;
  totalCarrierCost: number;
  totalCustomerRevenue: number;
  totalGrossMargin: number;
  matchedCount: number;
  discrepancyCount: number;
  ghostLabelCount: number;
  byoaSkipCount: number;
  clawbackGenerated: number;
  status: 'UPLOADED' | 'RECONCILED' | 'CLOSED';
  createdAt: string;
}

interface CarrierBillLineRow {
  id: string;
  rowNo: number;
  trackingNo: string;
  outboundOrderId?: string | null;
  outboundOrderNo?: string | null;
  customerId?: string | null;
  customerName?: string | null;
  isByoa: boolean;
  warehouseBilledWtKg?: number | null;
  carrierBilledWtKg?: number | null;
  carrierDimensionsRaw?: string | null;
  carrierBaseCost: number;
  carrierFuelCost: number;
  carrierSurchargesCost: number;
  carrierSurchargeCodes?: string | null;
  carrierTotalCost: number;
  expectedCarrierCost?: number | null;
  costVariance?: number | null;
  customerBilledRevenue?: number | null;
  revenueSource?: string | null;
  grossMargin?: number | null;
  suggestedClawback: number;
  clawbackBasis?: string | null;
  auditFlag: AuditFlag;
  auditReasons: string[];
  clawbackManualChargeId?: string | null;
  clawbackManualChargeNo?: string | null;
  clawbackAmount?: number | null;
}

interface MarginSummaryData {
  overview: {
    batchCount: number;
    totalShipments: number;
    matchedWarehouseShipments: number;
    byoaShipments: number;
    ghostLabels: number;
    discrepancyCount: number;
    totalRevenue: number;
    totalCarrierCost: number;
    totalGrossMargin: number;
    marginPct: number;
    totalClawbackRecovered: number;
    adjustedGrossMargin: number;
    adjustedMarginPct: number;
  };
  byCustomer: Array<{
    customerId: string;
    customerName: string;
    shipments: number;
    revenue: number;
    carrierCost: number;
    grossMargin: number;
    clawbackRecovered: number;
    adjustedMargin: number;
    marginPct: number;
    discrepancyCount: number;
  }>;
  byCarrier: Array<{
    carrier: string;
    shipments: number;
    revenue: number;
    carrierCost: number;
    grossMargin: number;
    clawbackRecovered: number;
    adjustedMargin: number;
    marginPct: number;
    dimJumpCount: number;
    surchargeCount: number;
    overbillCount: number;
    ghostCount: number;
  }>;
}

type ColumnMapping = {
  trackingNo: string;
  carrierTotalCost: string;
  carrierBilledWtKg?: string;
  carrierDimensionsRaw?: string;
  carrierBaseCost?: string;
  carrierFuelCost?: string;
  carrierSurchargesCost?: string;
  carrierSurchargeCodes?: string;
};

const CARRIER_PRESETS: Record<
  string,
  { labelEn: string; labelZh: string; hints: Record<keyof ColumnMapping, string[]> }
> = {
  UPS: {
    labelEn: 'UPS Billing Center CSV',
    labelZh: 'UPS 账单中心 CSV',
    hints: {
      trackingNo: ['tracking number', 'tracking_no', 'tracking', 'lead shipment number'],
      carrierTotalCost: ['net amount', 'billed charge', 'total charge', 'total_cost', 'total'],
      carrierBilledWtKg: ['billed weight', 'billed_weight_kg', 'weight', 'actual weight'],
      carrierDimensionsRaw: ['dimensions', 'billed dims', 'package dims', 'dims'],
      carrierBaseCost: ['base charge', 'transportation charge', 'base_cost'],
      carrierFuelCost: ['fuel surcharge', 'fuel_cost', 'fuel'],
      carrierSurchargesCost: ['surcharge', 'accessorial', 'surcharges_cost', 'additional charges'],
      carrierSurchargeCodes: ['charge description', 'surcharge_codes', 'charge code', 'fee code'],
    },
  },
  FEDEX: {
    labelEn: 'FedEx Billing Online CSV',
    labelZh: 'FedEx 在线账单 CSV',
    hints: {
      trackingNo: ['express or ground tracking id', 'tracking id', 'tracking_no', 'tracking'],
      carrierTotalCost: ['net charge amount', 'total_cost', 'net charge', 'total'],
      carrierBilledWtKg: ['rated weight amount', 'billed_weight_kg', 'weight'],
      carrierDimensionsRaw: ['dim length', 'dimensions', 'dims'],
      carrierBaseCost: ['transportation charge amount', 'base_cost', 'base'],
      carrierFuelCost: ['fuel surcharge', 'fuel_cost', 'fuel'],
      carrierSurchargesCost: ['misc charge', 'surcharges_cost', 'surcharge'],
      carrierSurchargeCodes: ['tracking id charge description', 'surcharge_codes', 'description'],
    },
  },
  PUROLATOR: {
    labelEn: 'Purolator E-Billing CSV',
    labelZh: 'Purolator 电子账单 CSV',
    hints: {
      trackingNo: ['pin', 'tracking_no', 'tracking number', 'tracking'],
      carrierTotalCost: ['total', 'net total', 'total_cost', 'amount'],
      carrierBilledWtKg: ['billed weight', 'billed_weight_kg', 'weight (kg)', 'weight'],
      carrierDimensionsRaw: ['dimensions', 'dims'],
      carrierBaseCost: ['freight', 'base charge', 'base_cost'],
      carrierFuelCost: ['fuel', 'fuel surcharge', 'fuel_cost'],
      carrierSurchargesCost: ['surcharges', 'accessorials', 'surcharges_cost'],
      carrierSurchargeCodes: ['surcharge codes', 'surcharge_codes', 'special handling'],
    },
  },
  CANADA_POST: {
    labelEn: 'Canada Post EST Invoice CSV',
    labelZh: 'Canada Post EST 账单 CSV',
    hints: {
      trackingNo: ['tracking pin', 'tracking_no', 'tracking number', 'pin'],
      carrierTotalCost: ['total charges', 'total_cost', 'total'],
      carrierBilledWtKg: ['billed weight', 'billed_weight_kg', 'weight'],
      carrierDimensionsRaw: ['dimensions', 'dims'],
      carrierBaseCost: ['base price', 'base_cost'],
      carrierFuelCost: ['fuel surcharge', 'fuel_cost'],
      carrierSurchargesCost: ['options / surcharges', 'surcharges_cost', 'surcharge'],
      carrierSurchargeCodes: ['option codes', 'surcharge_codes'],
    },
  },
  USPS: {
    labelEn: 'USPS / Shippo / EasyPost Export CSV',
    labelZh: 'USPS / Shippo / EasyPost 导出 CSV',
    hints: {
      trackingNo: ['tracking_number', 'tracking_no', 'tracking', 'usps tracking'],
      carrierTotalCost: ['total_cost', 'amount', 'postage_total', 'total'],
      carrierBilledWtKg: ['billed_weight_kg', 'carrier_weight', 'weight_kg', 'weight'],
      carrierDimensionsRaw: ['dimensions', 'carrier_dims', 'dims'],
      carrierBaseCost: ['base_cost', 'postage', 'base'],
      carrierFuelCost: ['fuel_cost', 'fuel'],
      carrierSurchargesCost: ['surcharges_cost', 'adjustment', 'surcharge'],
      carrierSurchargeCodes: ['surcharge_codes', 'adjustment_reason', 'reason'],
    },
  },
  OTHER: {
    labelEn: 'Generic Standard CSV',
    labelZh: '通用标准账单 CSV',
    hints: {
      trackingNo: ['tracking_no', 'trackingno', 'tracking', 'waybill', '运单号'],
      carrierTotalCost: ['total_cost', 'total', 'amount', '实扣总额', '总金额'],
      carrierBilledWtKg: ['billed_weight_kg', 'weight_kg', 'weight', '复测重', '计费重'],
      carrierDimensionsRaw: ['dimensions', 'dims', '尺寸'],
      carrierBaseCost: ['base_cost', 'base', '基础运费'],
      carrierFuelCost: ['fuel_cost', 'fuel', '燃油费'],
      carrierSurchargesCost: ['surcharges_cost', 'surcharge', '附加费'],
      carrierSurchargeCodes: ['surcharge_codes', 'codes', '附加费代码'],
    },
  },
};

function parseCsvText(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) lines.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) lines.push(row);

  if (lines.length < 2) return { headers: [], rows: [] };
  const headers = lines[0].map((h, idx) => h || `Column_${idx + 1}`);
  const rows = lines.slice(1).map((vals) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = vals[idx] ?? '';
    });
    return obj;
  });
  return { headers, rows };
}

function autoMatchColumns(headers: string[], carrier: string): ColumnMapping {
  const preset = CARRIER_PRESETS[carrier] ?? CARRIER_PRESETS.OTHER;
  const fallback = CARRIER_PRESETS.OTHER;
  const lowerHeaders = headers.map((h) => ({ raw: h, lower: h.toLowerCase().trim() }));

  const findMatch = (field: keyof ColumnMapping): string | undefined => {
    const candidates = [...(preset.hints[field] ?? []), ...(fallback.hints[field] ?? [])];
    for (const hint of candidates) {
      const exact = lowerHeaders.find((h) => h.lower === hint);
      if (exact) return exact.raw;
    }
    for (const hint of candidates) {
      const partial = lowerHeaders.find((h) => h.lower.includes(hint));
      if (partial) return partial.raw;
    }
    return undefined;
  };

  return {
    trackingNo: findMatch('trackingNo') ?? headers[0] ?? '',
    carrierTotalCost: findMatch('carrierTotalCost') ?? headers[1] ?? '',
    carrierBilledWtKg: findMatch('carrierBilledWtKg'),
    carrierDimensionsRaw: findMatch('carrierDimensionsRaw'),
    carrierBaseCost: findMatch('carrierBaseCost'),
    carrierFuelCost: findMatch('carrierFuelCost'),
    carrierSurchargesCost: findMatch('carrierSurchargesCost'),
    carrierSurchargeCodes: findMatch('carrierSurchargeCodes'),
  };
}

const parseMoney = (val: unknown): number => {
  if (val === null || val === undefined) return 0;
  const cleaned = String(val).replace(/[^0-9.-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
};

const AUDIT_FLAG_META: Record<AuditFlag, { labelEn: string; labelZh: string; tone: V4Tone }> = {
  OK: { labelEn: 'Matched OK', labelZh: '正常通过', tone: 'green' },
  DIM_JUMP: { labelEn: 'DIM Reweigh Jump', labelZh: '复测跳档', tone: 'red' },
  EXTRA_SURCHARGE: { labelEn: 'Extra Surcharge', labelZh: '补收附加费', tone: 'amber' },
  NEGATIVE_MARGIN: { labelEn: 'Negative Margin', labelZh: '运费倒挂', tone: 'red' },
  CARRIER_OVERBILL: { labelEn: 'Carrier Overbill', labelZh: '承运商超扣', tone: 'amber' },
  GHOST_TRACKING: { labelEn: 'Ghost Label', labelZh: '幽灵面单', tone: 'red' },
  BYOA_SKIP: { labelEn: 'BYOA Exempt', labelZh: '自备账号免审', tone: 'neutral' },
};

const CarrierReconcilePage: React.FC = () => {
  const { tr } = useI18n();
  const [activeTab, setActiveTab] = useState<'batches' | 'audit' | 'margin'>('batches');

  // Batch list state
  const [batches, setBatches] = useState<ImportBatchSummary[]>([]);
  const [loadingBatches, setLoadingBatches] = useState(false);
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);

  // Batch detail & audit lines state
  const [detailBatch, setDetailBatch] = useState<(ImportBatchSummary & { lines: CarrierBillLineRow[] }) | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [flagFilter, setFlagFilter] = useState<string>('ALL');
  const [unclawedOnly, setUnclawedOnly] = useState(false);
  const [searchQ, setSearchQ] = useState('');
  const [appliedQ, setAppliedQ] = useState('');
  const [selectedLineIds, setSelectedLineIds] = useState<string[]>([]);
  const [clawbackOverrides, setClawbackOverrides] = useState<Record<string, number>>({});

  // Clawback confirm modal
  const [clawbackModalOpen, setClawbackModalOpen] = useState(false);
  const [clawbackTaxable, setClawbackTaxable] = useState(true);
  const [submittingClawback, setSubmittingClawback] = useState(false);

  // Margin dashboard state
  const [marginData, setMarginData] = useState<MarginSummaryData | null>(null);
  const [loadingMargin, setLoadingMargin] = useState(false);
  const [marginPeriod, setMarginPeriod] = useState('');
  const [marginCarrier, setMarginCarrier] = useState('');

  // CSV Import Modal state
  const [importOpen, setImportOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [impCarrier, setImpCarrier] = useState('UPS');
  const [impPeriod, setImpPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [impCurrency, setImpCurrency] = useState('CAD');
  const [impFileName, setImpFileName] = useState('');
  const [impMarkupPct, setImpMarkupPct] = useState(0);
  const [impDimTol, setImpDimTol] = useState(0.05);
  const [impOverbillTol, setImpOverbillTol] = useState(0.5);
  const [csvHeaders, setCsvHeaders] = useState<string[]>([]);
  const [csvRows, setCsvRows] = useState<Record<string, string>[]>([]);
  const [colMap, setColMap] = useState<ColumnMapping>({ trackingNo: '', carrierTotalCost: '' });

  const fetchBatches = useCallback(async () => {
    setLoadingBatches(true);
    try {
      const res: any = await request.get('/carrier-reconciliation/imports', {
        params: { page: 1, pageSize: 50 },
      });
      const list: ImportBatchSummary[] = Array.isArray(res?.data) ? res.data : [];
      setBatches(list);
      if (!selectedBatchId && list.length > 0) {
        setSelectedBatchId(list[0].id);
      }
    } catch {
      // request interceptor surfaces errors
    } finally {
      setLoadingBatches(false);
    }
  }, [selectedBatchId]);

  const fetchDetail = useCallback(
    async (id: string, flg = flagFilter, unclaw = unclawedOnly, q = appliedQ) => {
      setLoadingDetail(true);
      try {
        const res: any = await request.get(`/carrier-reconciliation/imports/${id}`, {
          params: {
            auditFlag: flg !== 'ALL' ? flg : undefined,
            unclawedOnly: unclaw ? 'true' : undefined,
            q: q.trim() || undefined,
          },
        });
        const d = res?.data ?? null;
        setDetailBatch(d);
        setSelectedLineIds([]);
        if (d?.lines) {
          const nextMap: Record<string, number> = {};
          for (const l of d.lines as CarrierBillLineRow[]) {
            if (l.suggestedClawback > 0) nextMap[l.id] = l.suggestedClawback;
          }
          setClawbackOverrides(nextMap);
        }
      } catch {
        setDetailBatch(null);
      } finally {
        setLoadingDetail(false);
      }
    },
    [flagFilter, unclawedOnly, appliedQ],
  );

  const fetchMargin = useCallback(async () => {
    setLoadingMargin(true);
    try {
      const res: any = await request.get('/carrier-reconciliation/margin-summary', {
        params: {
          billingPeriod: marginPeriod.trim() || undefined,
          carrier: marginCarrier || undefined,
        },
      });
      setMarginData(res?.data ?? null);
    } catch {
      setMarginData(null);
    } finally {
      setLoadingMargin(false);
    }
  }, [marginPeriod, marginCarrier]);

  useEffect(() => {
    void fetchBatches();
  }, [fetchBatches]);

  useEffect(() => {
    if (activeTab === 'audit' && selectedBatchId) {
      void fetchDetail(selectedBatchId, flagFilter, unclawedOnly, appliedQ);
    }
  }, [activeTab, selectedBatchId, flagFilter, unclawedOnly, appliedQ, fetchDetail]);

  useEffect(() => {
    if (activeTab === 'margin') {
      void fetchMargin();
    }
  }, [activeTab, fetchMargin]);

  const loadCsvContent = (fileName: string, content: string, carrierOverride?: string) => {
    const parsed = parseCsvText(content);
    if (parsed.headers.length === 0 || parsed.rows.length === 0) {
      message.error(tr('CSV file has no valid header or data rows', 'CSV 文件缺少有效表头或明细行'));
      return;
    }
    setImpFileName(fileName);
    setCsvHeaders(parsed.headers);
    setCsvRows(parsed.rows);
    setColMap(autoMatchColumns(parsed.headers, carrierOverride ?? impCarrier));
    message.success(
      tr(
        `Parsed ${parsed.rows.length} rows from ${fileName}`,
        `已解析 ${fileName}，共 ${parsed.rows.length} 条承运商账单明细`,
      ),
    );
  };

  const handleLoadSampleCsv = () => {
    const sample = [
      'Tracking Number,Billed Weight,Dimensions,Base Charge,Fuel Surcharge,Surcharge,Charge Description,Net Amount',
      '1Z999AA10123456784,4.2,48x36x30 cm,14.50,2.40,6.50,RESIDENTIAL;AHS_DIMENSION,23.40',
      '1Z999AA10123456785,1.5,30x20x15 cm,8.20,1.35,0.00,,9.55',
      '1Z999GHOST00000001,2.0,32x24x18 cm,10.00,1.65,18.00,ADDRESS_CORRECTION,29.65',
    ].join('\n');
    loadCsvContent(`sample-${impCarrier.toLowerCase()}-${impPeriod}.csv`, sample);
  };

  const mappedPreviewLines = useMemo(() => {
    return csvRows.slice(0, 5).map((r, idx) => ({
      rowNo: idx + 1,
      trackingNo: colMap.trackingNo ? r[colMap.trackingNo] ?? '' : '',
      carrierBilledWtKg: colMap.carrierBilledWtKg ? parseMoney(r[colMap.carrierBilledWtKg]) : undefined,
      carrierDimensionsRaw: colMap.carrierDimensionsRaw ? r[colMap.carrierDimensionsRaw] ?? '' : '',
      carrierBaseCost: colMap.carrierBaseCost ? parseMoney(r[colMap.carrierBaseCost]) : 0,
      carrierFuelCost: colMap.carrierFuelCost ? parseMoney(r[colMap.carrierFuelCost]) : 0,
      carrierSurchargesCost: colMap.carrierSurchargesCost ? parseMoney(r[colMap.carrierSurchargesCost]) : 0,
      carrierSurchargeCodes: colMap.carrierSurchargeCodes ? r[colMap.carrierSurchargeCodes] ?? '' : '',
      carrierTotalCost: colMap.carrierTotalCost ? parseMoney(r[colMap.carrierTotalCost]) : 0,
    }));
  }, [csvRows, colMap]);

  const submitImport = async () => {
    if (csvRows.length === 0) {
      message.warning(tr('Please upload a carrier CSV file first', '请先上传承运商 CSV 账单文件'));
      return;
    }
    if (!colMap.trackingNo || !colMap.carrierTotalCost) {
      message.error(
        tr(
          'Tracking Number and Total Cost columns must be mapped',
          '「运单号」与「承运商实扣总额」列必须完成映射',
        ),
      );
      return;
    }

    const lines = csvRows
      .map((r, idx) => ({
        rowNo: idx + 1,
        trackingNo: String(r[colMap.trackingNo] ?? '').trim(),
        carrierBilledWtKg: colMap.carrierBilledWtKg
          ? parseMoney(r[colMap.carrierBilledWtKg]) || undefined
          : undefined,
        carrierDimensionsRaw: colMap.carrierDimensionsRaw
          ? String(r[colMap.carrierDimensionsRaw] ?? '').trim() || undefined
          : undefined,
        carrierBaseCost: colMap.carrierBaseCost ? parseMoney(r[colMap.carrierBaseCost]) : 0,
        carrierFuelCost: colMap.carrierFuelCost ? parseMoney(r[colMap.carrierFuelCost]) : 0,
        carrierSurchargesCost: colMap.carrierSurchargesCost
          ? parseMoney(r[colMap.carrierSurchargesCost])
          : 0,
        carrierSurchargeCodes: colMap.carrierSurchargeCodes
          ? String(r[colMap.carrierSurchargeCodes] ?? '').trim() || undefined
          : undefined,
        carrierTotalCost: parseMoney(r[colMap.carrierTotalCost]),
        rawRow: r,
      }))
      .filter((l) => l.trackingNo.length > 0);

    if (lines.length === 0) {
      message.error(tr('No non-empty tracking numbers found under mapped column', '映射的运单号列没有有效数据'));
      return;
    }

    setImporting(true);
    try {
      const res: any = await request.post('/carrier-reconciliation/imports', {
        carrier: impCarrier,
        billingPeriod: impPeriod,
        fileName: impFileName || `${impCarrier}-${impPeriod}.csv`,
        currency: impCurrency,
        surchargeMarkupPct: impMarkupPct,
        dimWeightToleranceKg: impDimTol,
        costOverbillTolerance: impOverbillTol,
        columnMapping: colMap,
        lines,
      });
      const created = res?.data;
      message.success(
        tr(
          `Reconciled ${created?.importNo}: ${created?.discrepancyCount ?? 0} discrepancies, ${created?.ghostLabelCount ?? 0} ghost labels`,
          `核销完成 ${created?.importNo}：命中差异 ${created?.discrepancyCount ?? 0} 票，幽灵面单 ${created?.ghostLabelCount ?? 0} 票`,
        ),
      );
      setImportOpen(false);
      await fetchBatches();
      if (created?.id) {
        setSelectedBatchId(created.id);
        setActiveTab('audit');
        await fetchDetail(created.id, 'ALL', false, '');
      }
    } catch {
      // request interceptor surfaces errors
    } finally {
      setImporting(false);
    }
  };

  const eligibleSelectedLines = useMemo(() => {
    if (!detailBatch) return [];
    const set = new Set(selectedLineIds);
    return detailBatch.lines.filter(
      (l) => set.has(l.id) && !l.clawbackManualChargeId && !!l.customerId && !l.isByoa,
    );
  }, [detailBatch, selectedLineIds]);

  const submitClawbacks = async () => {
    if (!detailBatch || eligibleSelectedLines.length === 0) return;
    const payloadItems = eligibleSelectedLines.map((l) => ({
      lineId: l.id,
      amount: clawbackOverrides[l.id] ?? l.suggestedClawback,
      taxable: clawbackTaxable,
    }));
    if (payloadItems.some((i) => !(Number(i.amount) > 0))) {
      message.error(tr('Every selected clawback line must have amount > 0', '每条勾选追补行的追补金额必须大于 0'));
      return;
    }
    setSubmittingClawback(true);
    try {
      const res: any = await request.post(`/carrier-reconciliation/imports/${detailBatch.id}/clawbacks`, {
        items: payloadItems,
      });
      const data = res?.data;
      message.success(
        tr(
          `Generated ${data?.createdCount ?? 0} clawback charges (${data?.totalClawbackAmount ?? 0} ${data?.currency ?? ''})`,
          `已成功向货主生成 ${data?.createdCount ?? 0} 条追补应收单（合计 ${data?.totalClawbackAmount ?? 0} ${data?.currency ?? ''}），将自动滚入下期月账单`,
        ),
      );
      setClawbackModalOpen(false);
      await Promise.all([fetchBatches(), fetchDetail(detailBatch.id, flagFilter, unclawedOnly, appliedQ)]);
    } catch {
      // request interceptor surfaces errors
    } finally {
      setSubmittingClawback(false);
    }
  };

  const handleCloseBatch = async (id: string) => {
    try {
      await request.post(`/carrier-reconciliation/imports/${id}/close`);
      message.success(tr('Reconciliation batch closed', '核销批次已关账归档'));
      await fetchBatches();
      if (detailBatch?.id === id) {
        await fetchDetail(id, flagFilter, unclawedOnly, appliedQ);
      }
    } catch {
      // request interceptor surfaces errors
    }
  };

  const batchColumns: V4Column<ImportBatchSummary>[] = [
    {
      key: 'importNo',
      title: tr('Batch #', '核销批次号'),
      width: 165,
      mono: true,
      render: (r) => <span className="v4-mono font-semibold text-v4-ink">{r.importNo}</span>,
    },
    {
      key: 'carrier',
      title: tr('Carrier / Period', '承运商 / 账期'),
      width: 170,
      render: (r) => (
        <Space size={6}>
          <Tag color="blue">{r.carrier}</Tag>
          <span className="v4-mono text-xs">{r.billingPeriod}</span>
        </Space>
      ),
    },
    {
      key: 'rows',
      title: tr('Rows / Matched', '总票数 / 命中'),
      width: 120,
      align: 'right',
      mono: true,
      render: (r) => `${r.totalRows} / ${r.matchedCount}`,
    },
    {
      key: 'alerts',
      title: tr('Discrepancies / Ghost', '差异 / 幽灵单'),
      width: 165,
      render: (r) => (
        <Space size={4}>
          <Tag color={r.discrepancyCount > 0 ? 'orange' : 'green'}>
            {tr('Diff', '差异')} {r.discrepancyCount}
          </Tag>
          {r.ghostLabelCount > 0 && (
            <Tag color="red" icon={<WarningOutlined />}>
              {tr('Ghost', '幽灵')} {r.ghostLabelCount}
            </Tag>
          )}
        </Space>
      ),
    },
    {
      key: 'ap',
      title: tr('Carrier AP', '承运商实扣'),
      width: 120,
      align: 'right',
      mono: true,
      render: (r) => `${r.totalCarrierCost.toFixed(2)} ${r.currency}`,
    },
    {
      key: 'margin',
      title: tr('Gross Margin', '账面毛利'),
      width: 125,
      align: 'right',
      mono: true,
      render: (r) => (
        <span className={r.totalGrossMargin < 0 ? 'text-red-500 font-semibold' : 'text-emerald-600 font-semibold'}>
          {r.totalGrossMargin >= 0 ? '+' : ''}
          {r.totalGrossMargin.toFixed(2)}
        </span>
      ),
    },
    {
      key: 'clawback',
      title: tr('Clawback Recovered', '已追补差价'),
      width: 130,
      align: 'right',
      mono: true,
      render: (r) => (
        <span className="text-v4-primary font-semibold">+{r.clawbackGenerated.toFixed(2)}</span>
      ),
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      width: 110,
      render: (r) => (
        <V4StatusPill
          label={r.status === 'CLOSED' ? tr('Closed', '已关账') : tr('Reconciled', '待审追补')}
          tone={r.status === 'CLOSED' ? 'neutral' : 'green'}
        />
      ),
    },
    {
      key: 'actions',
      title: tr('Actions', '操作'),
      width: 170,
      render: (r) => (
        <Space size={4}>
          <Button
            size="small"
            type="primary"
            ghost
            onClick={() => {
              setSelectedBatchId(r.id);
              setActiveTab('audit');
            }}
          >
            {tr('Audit & Clawback', '核销与追差')}
          </Button>
          {r.status !== 'CLOSED' && (
            <Popconfirm
              title={tr('Close this batch? Further clawbacks will be locked.', '确认关账？关账后不可再生成追补单。')}
              onConfirm={() => void handleCloseBatch(r.id)}
            >
              <Button size="small" icon={<LockOutlined />}>
                {tr('Close', '关账')}
              </Button>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];

  const auditLines = detailBatch?.lines ?? [];
  const selectableIds = auditLines
    .filter((l) => !l.clawbackManualChargeId && !!l.customerId && !l.isByoa && detailBatch?.status !== 'CLOSED')
    .map((l) => l.id);

  const toggleAllVisible = (checked: boolean) => {
    setSelectedLineIds(checked ? selectableIds : []);
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Carrier Cost Reconciliation & Clawback', '尾程承运商账单核销与差价追补')}
        subtitle={tr(
          'Reconcile UPS/FedEx/Purolator/Canada Post CSV bills against COST & SELL rate cards, catch DIM jumps & ghost labels, and claw back margin into ManualCharge.',
          '自动碰撞承运商月结 CSV 账单、底价卡 (COST) 与货主报价卡 (SELL)，拦截重测跳档、隐形附加费与幽灵面单，一键生成货主追补单。',
        )}
        extra={
          <Button
            type="primary"
            icon={<UploadOutlined />}
            onClick={() => {
              setCsvHeaders([]);
              setCsvRows([]);
              setImpFileName('');
              setImportOpen(true);
            }}
          >
            {tr('Import Carrier CSV', '导入承运商账单 CSV')}
          </Button>
        }
      />

      <V4Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="overflow-x-auto">
            <V4Segmented
              value={activeTab}
              onChange={(v) => setActiveTab(v as 'batches' | 'audit' | 'margin')}
              options={[
                { value: 'batches', label: `${tr('Import Batches', '核销批次台账')} (${batches.length})` },
                { value: 'audit', label: tr('Discrepancy Audit', '四象限审计追差') },
                { value: 'margin', label: tr('Margin P&L', '真实毛利看板') },
              ]}
            />
          </div>
          {activeTab === 'audit' && (
            <Space wrap>
              <Select
                style={{ width: 290 }}
                value={selectedBatchId ?? undefined}
                onChange={(v) => setSelectedBatchId(v)}
                placeholder={tr('Select batch', '选择核销批次')}
                options={batches.map((b) => ({
                  value: b.id,
                  label: `${b.importNo} · ${b.carrier} ${b.billingPeriod} (${tr(`${b.discrepancyCount} diff`, `${b.discrepancyCount} 差异`)})`,
                }))}
              />
              {detailBatch && (
                <V4StatusPill
                  label={detailBatch.status === 'CLOSED' ? tr('Closed', '已关账') : tr('Open for Clawback', '可追补')}
                  tone={detailBatch.status === 'CLOSED' ? 'neutral' : 'green'}
                />
              )}
              <Checkbox checked={unclawedOnly} onChange={(e) => setUnclawedOnly(e.target.checked)}>
                {tr('Unclawed Only', '仅看未追补')}
              </Checkbox>
              <Button
                type="primary"
                icon={<DollarOutlined />}
                disabled={eligibleSelectedLines.length === 0 || detailBatch?.status === 'CLOSED'}
                onClick={() => setClawbackModalOpen(true)}
              >
                {tr(
                  `Generate Clawback (${eligibleSelectedLines.length})`,
                  `一键生成货主追补单 (${eligibleSelectedLines.length})`,
                )}
              </Button>
            </Space>
          )}
          {activeTab === 'margin' && (
            <Space wrap>
              <Input
                placeholder="YYYY-MM"
                value={marginPeriod}
                onChange={(e) => setMarginPeriod(e.target.value)}
                style={{ width: 130 }}
                className="v4-mono"
              />
              <Select
                allowClear
                placeholder={tr('All Carriers', '全部承运商')}
                value={marginCarrier || undefined}
                onChange={(v) => setMarginCarrier(v ?? '')}
                style={{ width: 150 }}
                options={Object.keys(CARRIER_PRESETS).map((k) => ({ value: k, label: k }))}
              />
              <Button type="primary" onClick={() => void fetchMargin()} loading={loadingMargin}>
                {tr('Refresh', '查询')}
              </Button>
            </Space>
          )}
        </div>

        {activeTab === 'batches' && (
          <V4DataTable
            rowKey="id"
            columns={batchColumns}
            dataSource={batches}
            loading={loadingBatches}
            emptyText={tr('No carrier bills imported yet — click Import Carrier CSV to begin', '尚未导入任何承运商月结账单，点击右上角导入 CSV 开始核销')}
          />
        )}

        {activeTab === 'audit' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <V4Segmented
                value={flagFilter}
                onChange={setFlagFilter}
                options={[
                  { value: 'ALL', label: tr('All', '全部') },
                  { value: 'DISCREPANCIES', label: tr('All Diffs', '全部异常') },
                  { value: 'DIM_JUMP', label: tr('DIM Jump', '复测跳档') },
                  { value: 'EXTRA_SURCHARGE', label: tr('Surcharges', '额外附加费') },
                  { value: 'NEGATIVE_MARGIN', label: tr('Neg Margin', '运费倒挂') },
                  { value: 'CARRIER_OVERBILL', label: tr('Overbill', '承运商超扣') },
                  { value: 'GHOST_TRACKING', label: tr('Ghost', '幽灵面单') },
                  { value: 'BYOA_SKIP', label: tr('BYOA Exempt', '自备账号') },
                ]}
              />
              <V4FilterBar
                searchValue={searchQ}
                onSearchChange={setSearchQ}
                onSearchSubmit={() => setAppliedQ(searchQ)}
                searchPlaceholder={tr('Tracking #, order #, customer, surcharge...', '搜索运单号、出库单号、货主、附加费码…')}
                onReset={() => {
                  setSearchQ('');
                  setAppliedQ('');
                  setFlagFilter('ALL');
                  setUnclawedOnly(false);
                }}
                onRefresh={() => selectedBatchId && void fetchDetail(selectedBatchId, flagFilter, unclawedOnly, appliedQ)}
                loading={loadingDetail}
              />
            </div>

            <Table<CarrierBillLineRow>
              rowKey="id"
              size="small"
              loading={loadingDetail}
              dataSource={auditLines}
              scroll={{ x: 1320 }}
              pagination={{ pageSize: 25 }}
              columns={[
                {
                  title: (
                    <Checkbox
                      checked={selectableIds.length > 0 && selectedLineIds.length === selectableIds.length}
                      indeterminate={selectedLineIds.length > 0 && selectedLineIds.length < selectableIds.length}
                      onChange={(e) => toggleAllVisible(e.target.checked)}
                    />
                  ),
                  width: 44,
                  render: (_: unknown, r: CarrierBillLineRow) => {
                    const disabled =
                      !!r.clawbackManualChargeId || !r.customerId || r.isByoa || detailBatch?.status === 'CLOSED';
                    return (
                      <Checkbox
                        disabled={disabled}
                        checked={selectedLineIds.includes(r.id)}
                        onChange={(e) => {
                          setSelectedLineIds((prev) =>
                            e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id),
                          );
                        }}
                      />
                    );
                  },
                },
                {
                  title: tr('Tracking / Order', '运单号 / 出库单'),
                  width: 195,
                  render: (_: unknown, r: CarrierBillLineRow) => (
                    <div>
                      <div className="v4-mono text-xs font-semibold text-v4-ink">{r.trackingNo}</div>
                      <div className="text-[11px] text-v4-muted">
                        {r.outboundOrderNo ? `${r.outboundOrderNo} · ${r.customerName ?? ''}` : tr('Unmatched', '无匹配系统单')}
                      </div>
                    </div>
                  ),
                },
                {
                  title: tr('Audit Flag', '审计结论'),
                  width: 135,
                  render: (_: unknown, r: CarrierBillLineRow) => {
                    const meta = AUDIT_FLAG_META[r.auditFlag] ?? AUDIT_FLAG_META.OK;
                    return (
                      <Tooltip title={r.auditReasons.join(' | ') || tr('No issues', '核销正常')}>
                        <span>
                          <V4StatusPill label={tr(meta.labelEn, meta.labelZh)} tone={meta.tone} />
                        </span>
                      </Tooltip>
                    );
                  },
                },
                {
                  title: tr('Wt (WH → Carrier)', '计费重 (仓 → 承运商)'),
                  width: 150,
                  render: (_: unknown, r: CarrierBillLineRow) => (
                    <div className="v4-mono text-xs">
                      <div>
                        {r.warehouseBilledWtKg ?? '—'} →{' '}
                        <span
                          className={
                            r.carrierBilledWtKg && r.warehouseBilledWtKg && r.carrierBilledWtKg > r.warehouseBilledWtKg
                              ? 'text-red-500 font-bold'
                              : ''
                          }
                        >
                          {r.carrierBilledWtKg ?? '—'}
                        </span>{' '}
                        kg
                      </div>
                      {r.carrierDimensionsRaw && (
                        <div className="text-[11px] text-v4-muted">{r.carrierDimensionsRaw}</div>
                      )}
                    </div>
                  ),
                },
                {
                  title: tr('Surcharges', '附加费明细'),
                  width: 145,
                  render: (_: unknown, r: CarrierBillLineRow) => (
                    <div className="text-xs">
                      <div className="v4-mono font-medium">
                        {r.carrierSurchargesCost > 0 ? `+${r.carrierSurchargesCost.toFixed(2)}` : '0.00'}
                      </div>
                      {r.carrierSurchargeCodes && (
                        <div className="text-[11px] text-amber-600 truncate max-w-[135px]" title={r.carrierSurchargeCodes}>
                          {r.carrierSurchargeCodes}
                        </div>
                      )}
                    </div>
                  ),
                },
                {
                  title: tr('AR (Customer)', '货主应收 AR'),
                  width: 120,
                  align: 'right' as const,
                  render: (_: unknown, r: CarrierBillLineRow) => (
                    <div className="v4-mono text-xs">
                      <div>{r.customerBilledRevenue != null ? r.customerBilledRevenue.toFixed(2) : '—'}</div>
                      {r.revenueSource === 'SELL_ESTIMATE' && (
                        <Tag color="geekblue" style={{ fontSize: 10, lineHeight: '14px', margin: 0 }}>
                          {tr('Est', '试算')}
                        </Tag>
                      )}
                    </div>
                  ),
                },
                {
                  title: tr('AP (Carrier)', '承运商实扣 AP'),
                  width: 125,
                  align: 'right' as const,
                  render: (_: unknown, r: CarrierBillLineRow) => (
                    <div className="v4-mono text-xs">
                      <div className="font-semibold">{r.carrierTotalCost.toFixed(2)}</div>
                      {r.costVariance != null && r.costVariance > 0.5 && (
                        <div className="text-[10.5px] text-amber-600">
                          {tr(`+${r.costVariance.toFixed(2)} vs COST`, `超底价 +${r.costVariance.toFixed(2)}`)}
                        </div>
                      )}
                    </div>
                  ),
                },
                {
                  title: tr('Margin', '单票毛利'),
                  width: 95,
                  align: 'right' as const,
                  render: (_: unknown, r: CarrierBillLineRow) =>
                    r.grossMargin == null ? (
                      <span className="text-v4-muted">—</span>
                    ) : (
                      <span
                        className={`v4-mono text-xs font-bold ${
                          r.grossMargin < 0 ? 'text-red-500' : 'text-emerald-600'
                        }`}
                      >
                        {r.grossMargin >= 0 ? '+' : ''}
                        {r.grossMargin.toFixed(2)}
                      </span>
                    ),
                },
                {
                  title: tr('Clawback Amount', '追补差价金额'),
                  width: 170,
                  render: (_: unknown, r: CarrierBillLineRow) => {
                    if (r.clawbackManualChargeNo) {
                      return (
                        <Tag color="green" icon={<CheckCircleOutlined />}>
                          {r.clawbackManualChargeNo} (+{Number(r.clawbackAmount ?? 0).toFixed(2)})
                        </Tag>
                      );
                    }
                    if (!r.customerId || r.isByoa) return <span className="text-v4-muted">—</span>;
                    return (
                      <InputNumber
                        size="small"
                        min={0}
                        precision={2}
                        style={{ width: 105 }}
                        value={clawbackOverrides[r.id] ?? r.suggestedClawback}
                        disabled={detailBatch?.status === 'CLOSED'}
                        onChange={(v) =>
                          setClawbackOverrides((prev) => ({ ...prev, [r.id]: Number(v ?? 0) }))
                        }
                      />
                    );
                  },
                },
              ]}
            />
          </div>
        )}

        {activeTab === 'margin' && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
              <div className="rounded-[14px] bg-v4-elevated border border-v4-border p-3">
                <div className="text-[11px] text-v4-muted">{tr('Total AR (Freight)', '运费应收 AR')}</div>
                <div className="mt-1 v4-mono text-lg font-bold text-v4-ink">
                  {(marginData?.overview.totalRevenue ?? 0).toFixed(2)}
                </div>
              </div>
              <div className="rounded-[14px] bg-v4-elevated border border-v4-border p-3">
                <div className="text-[11px] text-v4-muted">{tr('Total AP (Carrier)', '承运商实付 AP')}</div>
                <div className="mt-1 v4-mono text-lg font-bold text-v4-heading">
                  {(marginData?.overview.totalCarrierCost ?? 0).toFixed(2)}
                </div>
              </div>
              <div className="rounded-[14px] bg-v4-elevated border border-v4-border p-3">
                <div className="text-[11px] text-v4-muted">{tr('Raw Margin', '原始毛利 / 毛利率')}</div>
                <div
                  className={`mt-1 v4-mono text-lg font-bold ${
                    (marginData?.overview.totalGrossMargin ?? 0) < 0 ? 'text-red-500' : 'text-emerald-600'
                  }`}
                >
                  {(marginData?.overview.totalGrossMargin ?? 0).toFixed(2)} ({marginData?.overview.marginPct ?? 0}%)
                </div>
              </div>
              <div className="rounded-[14px] bg-v4-elevated border border-v4-border p-3">
                <div className="text-[11px] text-v4-muted">{tr('Clawback Recovered', '已追补挽回')}</div>
                <div className="mt-1 v4-mono text-lg font-bold text-v4-primary">
                  +{(marginData?.overview.totalClawbackRecovered ?? 0).toFixed(2)}
                </div>
              </div>
              <div className="rounded-[14px] bg-v4-elevated border border-v4-border p-3">
                <div className="text-[11px] text-v4-muted">{tr('Adjusted Margin', '追补后净毛利')}</div>
                <div className="mt-1 v4-mono text-lg font-bold text-emerald-600">
                  {(marginData?.overview.adjustedGrossMargin ?? 0).toFixed(2)} ({marginData?.overview.adjustedMarginPct ?? 0}%)
                </div>
              </div>
              <div className="rounded-[14px] bg-v4-elevated border border-v4-border p-3">
                <div className="text-[11px] text-v4-muted">{tr('Ghost Labels', '幽灵面单警报')}</div>
                <div
                  className={`mt-1 v4-mono text-lg font-bold ${
                    (marginData?.overview.ghostLabels ?? 0) > 0 ? 'text-red-500' : 'text-v4-muted'
                  }`}
                >
                  {marginData?.overview.ghostLabels ?? 0}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-[16px] border border-[var(--border-subtle)] bg-v4-card p-4">
                <h3 className="m-0 mb-3 text-[14px] font-semibold text-v4-heading">
                  {tr('Freight Margin by Customer (Worst First)', '分货主真实运费毛利排行（亏本优先预警）')}
                </h3>
                <Table
                  rowKey="customerId"
                  size="small"
                  loading={loadingMargin}
                  pagination={{ pageSize: 10 }}
                  dataSource={marginData?.byCustomer ?? []}
                  columns={[
                    { title: tr('Customer', '货主'), dataIndex: 'customerName' },
                    { title: tr('Parcels', '票数'), dataIndex: 'shipments', align: 'right' as const },
                    { title: tr('AR', '应收 AR'), dataIndex: 'revenue', align: 'right' as const, render: (v: number) => v.toFixed(2) },
                    { title: tr('AP', '实扣 AP'), dataIndex: 'carrierCost', align: 'right' as const, render: (v: number) => v.toFixed(2) },
                    {
                      title: tr('Margin', '净毛利'),
                      dataIndex: 'adjustedMargin',
                      align: 'right' as const,
                      render: (v: number) => (
                        <span className={v < 0 ? 'text-red-500 font-semibold' : 'text-emerald-600 font-semibold'}>
                          {v.toFixed(2)}
                        </span>
                      ),
                    },
                    {
                      title: tr('Clawback', '已追补'),
                      dataIndex: 'clawbackRecovered',
                      align: 'right' as const,
                      render: (v: number) => (v > 0 ? `+${v.toFixed(2)}` : '—'),
                    },
                  ]}
                />
              </div>

              <div className="rounded-[16px] border border-[var(--border-subtle)] bg-v4-card p-4">
                <h3 className="m-0 mb-3 text-[14px] font-semibold text-v4-heading">
                  {tr('Carrier Audit Scorecard', '分承运商账单质量与毛利审计')}
                </h3>
                <Table
                  rowKey="carrier"
                  size="small"
                  loading={loadingMargin}
                  pagination={false}
                  dataSource={marginData?.byCarrier ?? []}
                  columns={[
                    { title: tr('Carrier', '承运商'), dataIndex: 'carrier', render: (v: string) => <Tag color="blue">{v}</Tag> },
                    { title: tr('Parcels', '票数'), dataIndex: 'shipments', align: 'right' as const },
                    { title: tr('AP', '实扣 AP'), dataIndex: 'carrierCost', align: 'right' as const, render: (v: number) => v.toFixed(2) },
                    { title: tr('DIM Jump', '跳档'), dataIndex: 'dimJumpCount', align: 'right' as const },
                    { title: tr('Surcharge', '附加费'), dataIndex: 'surchargeCount', align: 'right' as const },
                    { title: tr('Overbill', '超底价'), dataIndex: 'overbillCount', align: 'right' as const },
                    { title: tr('Ghost', '幽灵'), dataIndex: 'ghostCount', align: 'right' as const },
                  ]}
                />
              </div>
            </div>
          </div>
        )}
      </V4Card>

      {/* Interactive CSV Import & Column Mapper Modal */}
      <Modal
        title={tr('Import Carrier CSV Bill & Map Columns', '导入承运商月结 CSV 账单并配置列映射')}
        open={importOpen}
        onOk={submitImport}
        onCancel={() => setImportOpen(false)}
        confirmLoading={importing}
        okText={tr('Run Auto-Reconciliation', '开始自动核销碰撞')}
        width={940}
        destroyOnHidden
      >
        <div className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div>
              <div className="text-xs text-v4-muted mb-1">{tr('Carrier Preset', '承运商模板')}</div>
              <Select
                style={{ width: '100%' }}
                value={impCarrier}
                onChange={(v) => {
                  setImpCarrier(v);
                  if (csvHeaders.length > 0) setColMap(autoMatchColumns(csvHeaders, v));
                }}
                options={Object.entries(CARRIER_PRESETS).map(([k, v]) => ({
                  value: k,
                  label: tr(v.labelEn, v.labelZh),
                }))}
              />
            </div>
            <div>
              <div className="text-xs text-v4-muted mb-1">{tr('Billing Period (YYYY-MM)', '结算账期')}</div>
              <Input value={impPeriod} onChange={(e) => setImpPeriod(e.target.value)} className="v4-mono" />
            </div>
            <div>
              <div className="text-xs text-v4-muted mb-1">{tr('Currency', '币种')}</div>
              <Select
                style={{ width: '100%' }}
                value={impCurrency}
                onChange={setImpCurrency}
                options={[
                  { value: 'CAD', label: 'CAD' },
                  { value: 'USD', label: 'USD' },
                  { value: 'AUD', label: 'AUD' },
                  { value: 'GBP', label: 'GBP' },
                ]}
              />
            </div>
            <div>
              <div className="text-xs text-v4-muted mb-1">{tr('Surcharge Clawback Markup %', '附加费追补加成 (%)')}</div>
              <InputNumber min={0} max={100} value={impMarkupPct} onChange={(v) => setImpMarkupPct(Number(v ?? 0))} style={{ width: '100%' }} />
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 items-end">
            <div>
              <div className="text-xs text-v4-muted mb-1">{tr('DIM Weight Tolerance (kg)', '重测跳档容差 (kg)')}</div>
              <InputNumber min={0} step={0.05} value={impDimTol} onChange={(v) => setImpDimTol(Number(v ?? 0.05))} style={{ width: '100%' }} />
            </div>
            <div>
              <div className="text-xs text-v4-muted mb-1">{tr('Cost Overbill Tolerance', '底价超扣容差')}</div>
              <InputNumber min={0} step={0.1} value={impOverbillTol} onChange={(v) => setImpOverbillTol(Number(v ?? 0.5))} style={{ width: '100%' }} />
            </div>
            <div className="col-span-2 flex items-center gap-2">
              <Upload
                accept=".csv,text/csv"
                showUploadList={false}
                beforeUpload={(file) => {
                  const reader = new FileReader();
                  reader.onload = (ev) => loadCsvContent(file.name, String(ev.target?.result ?? ''));
                  reader.readAsText(file);
                  return false;
                }}
              >
                <Button icon={<FileExcelOutlined />}>{tr('Select CSV File', '选择承运商 CSV 文件')}</Button>
              </Upload>
              <Button type="link" onClick={handleLoadSampleCsv}>
                {tr('Load Sample CSV', '加载测试样本 CSV')}
              </Button>
              {impFileName && (
                <Tag color="blue">
                  {impFileName} ({tr(`${csvRows.length} rows`, `${csvRows.length} 行`)})
                </Tag>
              )}
            </div>
          </div>

          {csvHeaders.length > 0 && (
            <>
              <div className="rounded-[12px] bg-v4-elevated border border-v4-border p-3">
                <div className="text-xs font-semibold text-v4-heading mb-2">
                  {tr('Interactive Column Mapping (Auto-matched, editable)', '交互式列映射（已自动模糊匹配，可手动微调）')}
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
                  {(
                    [
                      ['trackingNo', tr('Tracking # *', '运单号 *')],
                      ['carrierTotalCost', tr('Total Cost *', '实扣总金额 *')],
                      ['carrierBilledWtKg', tr('Billed Weight (kg)', '承运商复测重 (kg)')],
                      ['carrierDimensionsRaw', tr('Dimensions', '实测尺寸快照')],
                      ['carrierBaseCost', tr('Base Cost', '基础运费')],
                      ['carrierFuelCost', tr('Fuel Cost', '燃油附加费')],
                      ['carrierSurchargesCost', tr('Extra Surcharges', '额外附加费金额')],
                      ['carrierSurchargeCodes', tr('Surcharge Codes', '附加费代码/说明')],
                    ] as Array<[keyof ColumnMapping, string]>
                  ).map(([field, label]) => (
                    <div key={field}>
                      <div className="text-[11px] text-v4-muted mb-0.5">{label}</div>
                      <Select
                        allowClear={field !== 'trackingNo' && field !== 'carrierTotalCost'}
                        size="small"
                        style={{ width: '100%' }}
                        value={colMap[field] || undefined}
                        onChange={(v) => setColMap((prev) => ({ ...prev, [field]: v ?? '' }))}
                        options={csvHeaders.map((h) => ({ value: h, label: h }))}
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-xs text-v4-muted mb-1">
                  {tr('Mapped Preview (First 5 Rows)', '映射结果预览（前 5 行）')}
                </div>
                <Table
                  rowKey="rowNo"
                  size="small"
                  pagination={false}
                  scroll={{ x: 760 }}
                  dataSource={mappedPreviewLines}
                  columns={[
                    { title: '#', dataIndex: 'rowNo', width: 45 },
                    { title: tr('Tracking #', '运单号'), dataIndex: 'trackingNo', width: 165 },
                    { title: tr('Wt (kg)', '复测重'), dataIndex: 'carrierBilledWtKg', width: 80 },
                    { title: tr('Dims', '尺寸'), dataIndex: 'carrierDimensionsRaw', width: 120 },
                    { title: tr('Surcharge', '附加费'), dataIndex: 'carrierSurchargesCost', width: 85 },
                    { title: tr('Codes', '附加费码'), dataIndex: 'carrierSurchargeCodes', width: 145 },
                    { title: tr('Total AP', '实扣总额'), dataIndex: 'carrierTotalCost', width: 90 },
                  ]}
                />
              </div>
            </>
          )}
        </div>
      </Modal>

      {/* Batch Clawback Confirmation Modal */}
      <Modal
        title={tr('Confirm Customer Clawback Charges', '确认批量生成货主追补单 (ManualCharge)')}
        open={clawbackModalOpen}
        onOk={submitClawbacks}
        onCancel={() => setClawbackModalOpen(false)}
        confirmLoading={submittingClawback}
        okText={tr('Confirm & Create ManualCharge', '确认生成追补应收')}
        width={740}
      >
        <div className="space-y-3">
          <Alert
            type="info"
            showIcon
            message={tr(
              `Creating ${eligibleSelectedLines.length} CARRIER_CLAWBACK manual charges totaling ${eligibleSelectedLines
                .reduce((s, l) => s + Number(clawbackOverrides[l.id] ?? l.suggestedClawback), 0)
                .toFixed(2)} ${detailBatch?.currency ?? ''}`,
              `即将生成 ${eligibleSelectedLines.length} 条「尾程差价追补费 (CARRIER_CLAWBACK)」应收记录，合计 ${eligibleSelectedLines
                .reduce((s, l) => s + Number(clawbackOverrides[l.id] ?? l.suggestedClawback), 0)
                .toFixed(2)} ${detailBatch?.currency ?? ''}，系统将自动滚入对应货主的当期/下期月度账单。`,
            )}
          />
          <div className="flex items-center justify-between rounded-[10px] bg-v4-elevated border border-v4-border px-3 py-2">
            <span className="text-xs text-v4-heading">
              {tr('Taxable (apply warehouse province tax at monthly billing)', '计税（月结出账时按仓所在省/州自动计税）')}
            </span>
            <Switch checked={clawbackTaxable} onChange={setClawbackTaxable} />
          </div>
          <Table
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={eligibleSelectedLines}
            columns={[
              { title: tr('Tracking #', '运单号'), dataIndex: 'trackingNo' },
              { title: tr('Customer', '货主'), dataIndex: 'customerName' },
              {
                title: tr('Audit', '差异类型'),
                dataIndex: 'auditFlag',
                render: (f: AuditFlag) => {
                  const meta = AUDIT_FLAG_META[f];
                  return meta ? tr(meta.labelEn, meta.labelZh) : f;
                },
              },
              {
                title: tr('Final Clawback', '最终追补额'),
                width: 140,
                render: (_: unknown, r: CarrierBillLineRow) => (
                  <InputNumber
                    size="small"
                    min={0.01}
                    precision={2}
                    value={clawbackOverrides[r.id] ?? r.suggestedClawback}
                    onChange={(v) =>
                      setClawbackOverrides((prev) => ({ ...prev, [r.id]: Number(v ?? 0) }))
                    }
                  />
                ),
              },
            ]}
          />
        </div>
      </Modal>
    </div>
  );
};

export default CarrierReconcilePage;
