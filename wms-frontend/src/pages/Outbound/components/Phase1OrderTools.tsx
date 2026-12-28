import React, { useCallback, useEffect, useState } from 'react';
import { Button, Checkbox, DatePicker, Dropdown, Form, Input, Modal, Radio, Select, Space, Table, Tag } from 'antd';
import type { Dayjs } from 'dayjs';
import {
  CloudUploadOutlined,
  DownloadOutlined,
  EditOutlined,
  SyncOutlined,
  TagsOutlined,
} from '@ant-design/icons';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { formatCustomerLabel } from '../../../utils/customerLabel';

interface ExportFieldOpt {
  field: string;
  header: string;
  level?: 'ORDER' | 'LINE';
}

interface ExportTemplateRow {
  id: string;
  name: string;
  columns: ExportFieldOpt[];
  isDefault: boolean;
}

interface PlatformBatchRow {
  platformBatchNo: string;
  platformCode: string;
  orderCount: number;
  shippedCount: number;
}

export interface Phase1OrderToolsProps {
  onReloadOrders: () => void;
  visibleOrders: Array<{ id: string; orderNo: string; trackingNo?: string | null; carrier?: string | null }>;
  activeFilters?: {
    orderNo?: string;
    customerName?: string;
    status?: string;
  };
  selectedOrderIds?: string[];
}

export const Phase1OrderTools: React.FC<Phase1OrderToolsProps> = ({
  onReloadOrders,
  visibleOrders,
  activeFilters,
  selectedOrderIds = [],
}) => {
  const { tr } = useI18n();

  // Export & Template Mapping
  const [exportOpen, setExportOpen] = useState(false);
  const [fields, setFields] = useState<ExportFieldOpt[]>([]);
  const [templates, setTemplates] = useState<ExportTemplateRow[]>([]);
  const [customers, setCustomers] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [selectedTplId, setSelectedTplId] = useState<string>('');
  const [exportMode, setExportMode] = useState<'ORDER_SUMMARY' | 'LINE_DETAIL'>('ORDER_SUMMARY');
  const [exportFormat, setExportFormat] = useState<'XLSX' | 'CSV'>('XLSX');
  const [exportScope, setExportScope] = useState<'ALL' | 'SELECTED'>('ALL');
  const [exportCustomerId, setExportCustomerId] = useState<string>('');
  const [exportCreator, setExportCreator] = useState<string>('');
  const [exportDateField, setExportDateField] = useState<'createdAt' | 'submittedAt' | 'shippedAt'>('createdAt');
  const [exportDateRange, setExportDateRange] = useState<[Dayjs | null, Dayjs | null] | null>(null);
  const [tplName, setTplName] = useState('');
  const [tplFields, setTplFields] = useState<string[]>([
    'orderNo',
    'status',
    'customerCode',
    'carrier',
    'trackingNo',
    'packageBillingWeight',
  ]);
  const [working, setWorking] = useState(false);

  // Batch Weight Update
  const [weightOpen, setWeightOpen] = useState(false);
  const [weightText, setWeightText] = useState('');
  const [weightReason, setWeightReason] = useState('');

  // Label Upload
  const [labelOpen, setLabelOpen] = useState(false);
  const [labelForm] = Form.useForm();
  const [labelFile, setLabelFile] = useState<{ fileName: string; format: 'PDF' | 'ZPL' | 'PNG'; contentBase64: string } | null>(null);

  // Platform Batches
  const [batchOpen, setBatchOpen] = useState(false);
  const [platformBatches, setPlatformBatches] = useState<PlatformBatchRow[]>([]);
  const [batchOrderIds, setBatchOrderIds] = useState<string[]>([]);
  const [batchPlatformCode, setBatchPlatformCode] = useState('TEMU');
  const [batchCustomNo, setBatchCustomNo] = useState('');

  const loadExportMeta = useCallback(async () => {
    try {
      const [fRes, tRes, cRes] = await Promise.all([
        request.get('/exports/fields'),
        request.get('/exports/templates'),
        request.get('/customers', { params: { pageSize: 200 } }).catch(() => ({ data: [] })),
      ]);
      setFields(Array.isArray((fRes as any)?.data) ? (fRes as any).data : []);
      setTemplates(Array.isArray((tRes as any)?.data) ? (tRes as any).data : []);
      setCustomers(Array.isArray((cRes as any)?.data) ? (cRes as any).data : []);
    } catch {
      // handled by interceptor
    }
  }, []);

  const loadPlatformBatches = useCallback(async () => {
    try {
      const res: any = await request.get('/outbound-orders/platform-batches');
      setPlatformBatches(Array.isArray(res?.data) ? res.data : []);
    } catch {
      // handled by interceptor
    }
  }, []);

  useEffect(() => {
    if (exportOpen) loadExportMeta();
  }, [exportOpen, loadExportMeta]);

  useEffect(() => {
    if (batchOpen) loadPlatformBatches();
  }, [batchOpen, loadPlatformBatches]);

  const handleSaveTemplate = async () => {
    if (!tplName.trim() || tplFields.length === 0) {
      message.warning(tr('Enter template name and pick at least one column', '请输入模板名称并至少勾选一个字段'));
      return;
    }
    const cols = tplFields.map((f) => ({
      field: f,
      header: fields.find((x) => x.field === f)?.header || f,
    }));
    setWorking(true);
    try {
      const res: any = await request.post('/exports/templates', {
        name: tplName.trim(),
        columns: cols,
      });
      message.success(tr('Export template saved', '导出模板已保存'));
      setTplName('');
      await loadExportMeta();
      if (res?.data?.id) setSelectedTplId(res.data.id);
    } catch {
      // handled by interceptor
    } finally {
      setWorking(false);
    }
  };

  const handleRunExport = async () => {
    setWorking(true);
    try {
      const useSelected = exportScope === 'SELECTED' && selectedOrderIds.length > 0;
      const res: any = await request.post('/exports/jobs', {
        entityType: 'OUTBOUND_ORDER',
        fileFormat: exportFormat,
        templateId: selectedTplId || undefined,
        selectedIds: useSelected ? selectedOrderIds : undefined,
        filters: useSelected
          ? undefined
          : {
              q: activeFilters?.orderNo?.trim() || undefined,
              customerName: !exportCustomerId ? (activeFilters?.customerName?.trim() || undefined) : undefined,
              customerId: exportCustomerId || undefined,
              status: activeFilters?.status?.trim() || undefined,
              creator: exportCreator.trim() || undefined,
              dateField: exportDateField,
              startDate: exportDateRange?.[0] ? exportDateRange[0].format('YYYY-MM-DD') : undefined,
              endDate: exportDateRange?.[1] ? exportDateRange[1].format('YYYY-MM-DD') : undefined,
            },
        options: { exportMode },
      });
      const job = res?.data;
      const estimated = job?.totalMatched ?? job?.rowCount ?? 0;
      message.success(
        tr(
          `Export task ${job?.jobNo ?? ''} submitted (~${estimated} rows). Check Top-Bar Exports to track progress and download.`,
          `导出任务 ${job?.jobNo ?? ''} 已提交（预计 ${estimated} 行），请在顶部「导出中心」查看进度并下载`,
        ),
      );
      window.dispatchEvent(new CustomEvent('cherry-wms:exports-updated'));
      setExportOpen(false);
    } catch {
      // handled by interceptor
    } finally {
      setWorking(false);
    }
  };

  const handleBatchWeight = async () => {
    const lines = weightText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const rows = lines
      .map((line) => {
        const parts = line.split(/[,\t\s]+/).filter(Boolean);
        const ref = parts[0];
        const actual = Number(parts[1]);
        const billing = parts[2] ? Number(parts[2]) : undefined;
        if (!ref || !Number.isFinite(actual) || actual <= 0) return null;
        return {
          orderNo: ref.startsWith('OUT-') ? ref : undefined,
          trackingNo: ref.startsWith('OUT-') ? undefined : ref,
          actualWeightKg: actual,
          billingWeightKg: billing && Number.isFinite(billing) && billing > 0 ? billing : undefined,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    if (rows.length === 0) {
      message.warning(tr('Enter rows formatted as: ORDER_NO,ACTUAL_KG[,BILLING_KG]', '请按格式输入：单号,实重kg[,计费重kg]'));
      return;
    }

    setWorking(true);
    try {
      const res: any = await request.post('/outbound-orders/batch-weight', {
        rows,
        reason: weightReason.trim() || undefined,
      });
      const data = res?.data;
      message.success(
        tr(
          `Updated ${data?.updatedCount ?? 0} / ${data?.total ?? rows.length} orders`,
          `批量改重完成：成功 ${data?.updatedCount ?? 0} / ${data?.total ?? rows.length} 单`,
        ),
      );
      setWeightOpen(false);
      setWeightText('');
      setWeightReason('');
      onReloadOrders();
    } catch {
      // handled by interceptor
    } finally {
      setWorking(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      message.error(tr('File exceeds 2MB limit', '面单文件超过 2MB 上限'));
      return;
    }
    const ext = file.name.split('.').pop()?.toUpperCase();
    const format: 'PDF' | 'ZPL' | 'PNG' =
      ext === 'ZPL' || ext === 'TXT' ? 'ZPL' : ext === 'PNG' ? 'PNG' : 'PDF';
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || '');
      const base64 = raw.includes(',') ? raw.split(',')[1] : raw;
      setLabelFile({ fileName: file.name, format, contentBase64: base64 });
    };
    reader.readAsDataURL(file);
  };

  const handleUploadLabel = async () => {
    const values = await labelForm.validateFields();
    if (!labelFile) {
      message.warning(tr('Please choose a PDF/ZPL/PNG label file', '请先选择 PDF / ZPL / PNG 面单文件'));
      return;
    }
    setWorking(true);
    try {
      await request.post(`/outbound-orders/${values.orderId}/labels`, {
        format: labelFile.format,
        fileName: labelFile.fileName,
        contentBase64: labelFile.contentBase64,
        carrier: values.carrier?.trim() || undefined,
        trackingNo: values.trackingNo?.trim() || undefined,
      });
      message.success(tr('Shipping label uploaded', '面单上传成功'));
      setLabelOpen(false);
      setLabelFile(null);
      labelForm.resetFields();
      onReloadOrders();
    } catch {
      // handled by interceptor
    } finally {
      setWorking(false);
    }
  };

  const handleAssignBatch = async () => {
    if (batchOrderIds.length === 0) {
      message.warning(tr('Select at least one order', '请至少选择一个出库单'));
      return;
    }
    setWorking(true);
    try {
      const res: any = await request.post('/outbound-orders/platform-batch', {
        orderIds: batchOrderIds,
        platformCode: batchPlatformCode,
        platformBatchNo: batchCustomNo.trim() || undefined,
      });
      message.success(
        tr(
          `Assigned batch ${res?.data?.platformBatchNo}`,
          `已分配平台发货批次 ${res?.data?.platformBatchNo}`,
        ),
      );
      setBatchOrderIds([]);
      setBatchCustomNo('');
      await loadPlatformBatches();
      onReloadOrders();
    } catch {
      // handled by interceptor
    } finally {
      setWorking(false);
    }
  };

  const handleSyncCarrierIssues = async () => {
    setWorking(true);
    try {
      const res: any = await request.post('/carriers/sync-issues');
      const d = res?.data;
      message.success(
        tr(
          `Scanned ${d?.scannedCount ?? 0} shipped orders, created ${d?.createdCount ?? 0} carrier issue(s)`,
          `已扫描 ${d?.scannedCount ?? 0} 票已发货订单，新增同步 ${d?.createdCount ?? 0} 条服务商问题件`,
        ),
      );
      onReloadOrders();
    } catch {
      // handled by interceptor
    } finally {
      setWorking(false);
    }
  };

  return (
    <>
      <Dropdown
        menu={{
          items: [
            {
              key: 'export',
              icon: <DownloadOutlined />,
              label: tr('Export Orders & Templates', '导出订单 / 模板映射'),
              onClick: () => setExportOpen(true),
            },
            {
              key: 'weight',
              icon: <EditOutlined />,
              label: tr('Update / Batch Update Weight', '更改 / 批量更改签出重'),
              onClick: () => setWeightOpen(true),
            },
            {
              key: 'label',
              icon: <CloudUploadOutlined />,
              label: tr('Upload Label (PDF/ZPL)', '标签上传 (PDF/ZPL)'),
              onClick: () => setLabelOpen(true),
            },
            {
              key: 'batch',
              icon: <TagsOutlined />,
              label: tr('Platform Shipping Batches', '平台发货批次'),
              onClick: () => setBatchOpen(true),
            },
            {
              key: 'sync',
              icon: <SyncOutlined />,
              label: tr('Sync Carrier Issues', '同步服务商问题件'),
              onClick: handleSyncCarrierIssues,
            },
          ],
        }}
      >
        <button type="button" className="v4-btn-ghost" disabled={working}>
          <span>{tr('Order Tools', '订单工具')}</span>
        </button>
      </Dropdown>

      {/* Export & Template Mapping Modal */}
      <Modal
        open={exportOpen}
        title={tr('Export Orders & Template Mapping', '导出订单与模板映射')}
        width={680}
        onCancel={() => setExportOpen(false)}
        onOk={handleRunExport}
        confirmLoading={working}
        okText={tr(`Submit Async ${exportFormat}`, `提交异步导出 ${exportFormat}`)}
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="text-[12.5px] font-semibold mb-1.5">
                {tr('File Format', '导出文件格式')}
              </div>
              <Radio.Group
                optionType="button"
                buttonStyle="solid"
                value={exportFormat}
                onChange={(e) => setExportFormat(e.target.value)}
                options={[
                  { value: 'XLSX', label: 'Excel (.xlsx)' },
                  { value: 'CSV', label: 'CSV (.csv)' },
                ]}
              />
            </div>

            {selectedOrderIds.length > 0 && (
              <div>
                <div className="text-[12.5px] font-semibold mb-1.5">
                  {tr('Export Scope', '导出范围')}
                </div>
                <Radio.Group
                  optionType="button"
                  buttonStyle="solid"
                  value={exportScope}
                  onChange={(e) => setExportScope(e.target.value)}
                  options={[
                    { value: 'ALL', label: tr('All Filtered', '全部筛选结果') },
                    {
                      value: 'SELECTED',
                      label: tr(`Selected (${selectedOrderIds.length})`, `已选 (${selectedOrderIds.length})`),
                    },
                  ]}
                />
              </div>
            )}
          </div>

          <div className="rounded-xl p-3 border border-v4-border space-y-2.5">
            <div className="text-[12.5px] font-semibold">
              {tr('Filter Scope (Optional)', '导出筛选条件（可选，自动继承当前列表搜索与状态）')}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder={tr('Filter by Customer', '按客户筛选')}
                value={exportCustomerId || undefined}
                onChange={(v) => setExportCustomerId(v || '')}
                options={customers.map((c) => ({
                  value: c.id,
                  label: formatCustomerLabel(c),
                }))}
              />
              <Input
                allowClear
                value={exportCreator}
                onChange={(e) => setExportCreator(e.target.value)}
                placeholder={tr('Filter by Creator', '按创建人筛选')}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <Select
                value={exportDateField}
                onChange={(v) => setExportDateField(v)}
                options={[
                  { value: 'createdAt', label: tr('Created Time', '创建时间') },
                  { value: 'submittedAt', label: tr('Submitted Time', '提交时间') },
                  { value: 'shippedAt', label: tr('Shipped Time', '出库时间') },
                ]}
              />
              <div className="sm:col-span-2">
                <DatePicker.RangePicker
                  className="w-full"
                  value={exportDateRange}
                  onChange={(vals) => setExportDateRange(vals)}
                />
              </div>
            </div>
          </div>

          <div>
            <div className="text-[12.5px] font-semibold mb-1.5">
              {tr('Export Granularity', '导出粒度模式')}
            </div>
            <Radio.Group
              value={exportMode}
              onChange={(e) => setExportMode(e.target.value)}
              className="w-full"
            >
              <Space direction="vertical" className="w-full">
                <Radio value="ORDER_SUMMARY">
                  <span className="font-medium">
                    {tr('Order Summary (1 row / order)', '订单汇总模式（1 行 / 订单）')}
                  </span>
                  <span className="ml-2 text-[11.5px] text-v4-muted">
                    {tr('Order-level 30 fields + SKU summary', '订单级字段 + SKU 汇总，适合对账与签出统计')}
                  </span>
                </Radio>
                <Radio value="LINE_DETAIL">
                  <span className="font-medium">
                    {tr('Line Detail (1 row / SKU · Full 41 Fields)', '商品明细展开模式（1 行 / SKU · 全 41 字段）')}
                  </span>
                  <span className="ml-2 text-[11.5px] text-v4-muted">
                    {tr(
                      'Order fee/weight/volume blanked on 2nd+ SKU rows to prevent Excel double-counting',
                      '同单第 2 行起自动留空订单级费用/重量/体积，防止 Excel SUM 重复加总',
                    )}
                  </span>
                </Radio>
              </Space>
            </Radio.Group>
          </div>

          <div>
            <div className="text-[12.5px] font-semibold mb-1.5">
              {tr('Select Export Template', '选择导出模板')}
            </div>
            <Select
              className="w-full"
              value={selectedTplId}
              onChange={(v) => setSelectedTplId(v)}
              options={[
                {
                  value: '',
                  label:
                    exportMode === 'LINE_DETAIL'
                      ? tr('System Default (Full 41-Field Line Detail)', '系统默认（全量 41 字段明细展开）')
                      : tr('System Default (Order Summary Columns)', '系统默认（订单级汇总全字段）'),
                },
                ...templates.map((t) => ({
                  value: t.id,
                  label: `${t.name} (${t.columns.length} cols)`,
                })),
              ]}
            />
          </div>

          <div className="rounded-xl p-3.5 border border-v4-border space-y-2.5">
            <div className="text-[12.5px] font-bold">
              {tr('Create Custom Export Template', '新建自定义导出模板')}
            </div>
            <div className="flex gap-2">
              <Input
                value={tplName}
                onChange={(e) => setTplName(e.target.value)}
                placeholder={tr('Template name e.g. Finance Monthly', '模板名称，如：财务对账模板')}
              />
              <Button onClick={handleSaveTemplate} loading={working}>
                {tr('Save Template', '保存模板')}
              </Button>
            </div>
            <div className="max-h-[240px] overflow-y-auto pr-1">
              <Checkbox.Group
                value={tplFields}
                onChange={(vals) => setTplFields(vals as string[])}
                className="grid grid-cols-1 sm:grid-cols-2 gap-1.5"
                options={fields.map((f) => ({
                  value: f.field,
                  label: (
                    <span className="text-[12px]">
                      {f.level === 'LINE' && <Tag color="purple" className="mr-1 text-[10px]">SKU</Tag>}
                      {f.header}
                    </span>
                  ),
                }))}
              />
            </div>
          </div>
        </div>
      </Modal>

      {/* Single & Batch Weight Update Modal */}
      <Modal
        open={weightOpen}
        title={tr('Update / Batch Update Checkout Weight', '单票 / 批量更改签出重')}
        onCancel={() => setWeightOpen(false)}
        onOk={handleBatchWeight}
        confirmLoading={working}
        okText={tr('Apply Weight Update', '确认更改重量')}
      >
        <div className="space-y-3">
          <div className="text-[12px] text-v4-muted">
            {tr(
              'One order per line: OrderNo (or TrackingNo), ActualWeightKg [, BillingWeightKg]',
              '每行一票，格式：出库单号(或跟踪号), 实重kg [, 计费重kg]，例如：OUT-261211-0001, 2.45, 2.80',
            )}
          </div>
          <Input.TextArea
            rows={6}
            value={weightText}
            onChange={(e) => setWeightText(e.target.value)}
            placeholder={'OUT-261211-0001, 2.45, 2.80\nTRK-CP-ABCDEF1234, 1.20'}
            className="font-mono text-[12px]"
          />
          <Input
            value={weightReason}
            onChange={(e) => setWeightReason(e.target.value)}
            placeholder={tr('Reason for weight adjustment (optional)', '改重原因（可选，写入审计日志）')}
          />
        </div>
      </Modal>

      {/* Label Upload Modal */}
      <Modal
        open={labelOpen}
        title={tr('Upload Customer Shipping Label', '订单标签上传 (PDF / ZPL / PNG)')}
        onCancel={() => setLabelOpen(false)}
        onOk={handleUploadLabel}
        confirmLoading={working}
        okText={tr('Upload Label', '确认上传')}
      >
        <Form form={labelForm} layout="vertical">
          <Form.Item name="orderId" label={tr('Order', '选择订单')} rules={[{ required: true }]}>
            <Select
              showSearch
              optionFilterProp="label"
              options={visibleOrders.map((o) => ({
                value: o.id,
                label: `${o.orderNo}${o.trackingNo ? ` (${o.trackingNo})` : ''}`,
              }))}
            />
          </Form.Item>
          <div className="grid grid-cols-2 gap-3">
            <Form.Item name="carrier" label={tr('Carrier (optional backfill)', '承运商（可选回填）')}>
              <Input placeholder="Canada Post / USPS" />
            </Form.Item>
            <Form.Item name="trackingNo" label={tr('Tracking No (optional backfill)', '跟踪号（可选回填）')}>
              <Input placeholder="TRK-..." />
            </Form.Item>
          </div>
          <div className="space-y-1.5">
            <div className="text-[12.5px] font-medium">{tr('Label File (<= 2MB)', '面单文件（上限 2MB）')}</div>
            <input type="file" accept=".pdf,.zpl,.txt,.png" onChange={handleFileChange} />
            {labelFile && (
              <div className="text-[12px] text-green-600 font-medium">
                {labelFile.fileName} ({labelFile.format})
              </div>
            )}
          </div>
        </Form>
      </Modal>

      {/* Platform Shipping Batches Modal */}
      <Modal
        open={batchOpen}
        title={tr('Platform Shipping Batches', '平台发货批次 (Temu / TikTok / Shein)')}
        width={680}
        onCancel={() => setBatchOpen(false)}
        footer={null}
      >
        <div className="space-y-4">
          <div className="rounded-xl p-3.5 border border-v4-border space-y-2.5">
            <div className="text-[12.5px] font-bold">
              {tr('Assign Orders to Platform Batch', '创建 / 分配平台发货批次')}
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <Select
                value={batchPlatformCode}
                onChange={setBatchPlatformCode}
                options={[
                  { value: 'TEMU', label: 'TEMU' },
                  { value: 'TIKTOK', label: 'TIKTOK' },
                  { value: 'SHEIN', label: 'SHEIN' },
                  { value: 'AMAZON', label: 'AMAZON' },
                  { value: 'SHOPIFY', label: 'SHOPIFY' },
                ]}
              />
              <Input
                value={batchCustomNo}
                onChange={(e) => setBatchCustomNo(e.target.value)}
                placeholder={tr('Custom Batch No (optional)', '自定义批次号（留空自动生成）')}
              />
            </div>
            <Select
              mode="multiple"
              className="w-full"
              value={batchOrderIds}
              onChange={setBatchOrderIds}
              placeholder={tr('Select orders from current page...', '选择当前页出库单加入批次…')}
              options={visibleOrders.map((o) => ({ value: o.id, label: o.orderNo }))}
            />
            <Space>
              <Button type="primary" onClick={handleAssignBatch} loading={working}>
                {tr('Assign Batch', '分配批次')}
              </Button>
            </Space>
          </div>

          <Table
            rowKey="platformBatchNo"
            size="small"
            pagination={false}
            dataSource={platformBatches}
            columns={[
              { title: tr('Batch No', '平台批次号'), dataIndex: 'platformBatchNo', render: (v: string) => <span className="font-mono font-semibold">{v}</span> },
              { title: tr('Platform', '平台'), dataIndex: 'platformCode', render: (v: string) => <Tag color="blue">{v}</Tag> },
              { title: tr('Orders', '订单数'), dataIndex: 'orderCount' },
              { title: tr('Shipped', '已发货'), dataIndex: 'shippedCount' },
            ]}
          />
        </div>
      </Modal>
    </>
  );
};

export default Phase1OrderTools;
