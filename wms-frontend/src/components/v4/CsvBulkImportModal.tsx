import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, Modal, Space, Table, Tag } from 'antd';
import { DownloadOutlined, UploadOutlined } from '@ant-design/icons';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import { downloadTextFile } from '../../utils/download';
import { useI18n } from '../../i18n';

/** Deterministic dual-32-bit FNV-1a key so retries of the exact same CSV + options share one Idempotency-Key. */
function buildCsvIdempotencyKey(endpoint: string, extraPayloadKey: string, csvText: string): string {
  const input = `${endpoint}|${extraPayloadKey}|${csvText}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `csv-imp-${p1}${p2}`;
}

export interface CsvImportResult {
  dryRun: boolean;
  committed?: boolean;
  totalRows: number;
  validCount: number;
  errorCount: number;
  created?: number;
  updated?: number;
  importedRows?: number;
  totalQtyPlanned?: number;
  totalQtyImported?: number;
  errors: Array<{ rowNo: number; code?: string; sku?: string; locationCode?: string; message: string }>;
  errorCsv: string | null;
}

export interface CsvBulkImportModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  templateEndpoint: string;
  importEndpoint: string;
  /** Extra payload fields merged into the POST request body (e.g., warehouseId, customerId, mode). */
  extraPayload?: Record<string, unknown>;
  /** Optional controls rendered above the CSV uploader (e.g., Warehouse / Customer / Mode selectors). */
  controls?: React.ReactNode;
  /** Optional validation hook before firing dryRun/commit; return error string to block. */
  validateBeforeSubmit?: () => string | null;
  onCommitted?: (result: CsvImportResult) => void;
}

export const CsvBulkImportModal: React.FC<CsvBulkImportModalProps> = ({
  open,
  onClose,
  title,
  subtitle,
  templateEndpoint,
  importEndpoint,
  extraPayload,
  controls,
  validateBeforeSubmit,
  onCommitted,
}) => {
  const { tr } = useI18n();
  const [csvText, setCsvText] = useState('');
  const [fileName, setFileName] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<CsvImportResult | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const extraPayloadKey = JSON.stringify(extraPayload ?? {});

  // Clear stale dry-run errors whenever external selectors (warehouse/customer/mode/refNo) change
  useEffect(() => {
    setResult(null);
  }, [extraPayloadKey]);

  const handleClose = () => {
    setResult(null);
    setCsvText('');
    setFileName('');
    onClose();
  };

  const handleDownloadTemplate = async () => {
    try {
      const res: any = await request.get(templateEndpoint);
      const data = res?.data;
      if (data?.csvText) {
        downloadTextFile(data.csvText, data.fileName || 'import-template.csv');
      }
    } catch {
      // handled by request interceptor
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setResult(null);
    const reader = new FileReader();
    reader.onload = () => {
      setCsvText(String(reader.result ?? ''));
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const submit = async (dryRun: boolean) => {
    const preErr = validateBeforeSubmit?.();
    if (preErr) {
      message.warning(preErr);
      return;
    }
    if (!csvText.trim()) {
      message.warning(tr('Please upload a CSV file or paste CSV rows first', '请先上传 CSV 文件或粘贴 CSV 内容'));
      return;
    }

    setLoading(true);
    try {
      const headers = dryRun
        ? undefined
        : { 'Idempotency-Key': buildCsvIdempotencyKey(importEndpoint, extraPayloadKey, csvText) };
      const res: any = await request.post(
        importEndpoint,
        {
          ...(extraPayload ?? {}),
          dryRun,
          csvText,
        },
        headers ? { headers } : undefined,
      );
      const data: CsvImportResult = res?.data;
      setResult(data);
      if (dryRun) {
        if (data.errorCount === 0) {
          message.success(
            tr(
              `Precheck passed: ${data.validCount} valid row(s) ready to import`,
              `校验通过：共 ${data.validCount} 行有效数据，可确认导入`,
            ),
          );
        } else {
          message.warning(
            tr(
              `Precheck found ${data.errorCount} error row(s) out of ${data.totalRows}`,
              `校验发现 ${data.errorCount} 行异常（共 ${data.totalRows} 行），请修正或下载错误明细`,
            ),
          );
        }
      } else {
        message.success(
          tr(
            `Import committed: ${data.validCount} row(s) processed`,
            `导入成功：已写入 ${data.validCount} 行数据`,
          ),
        );
        onCommitted?.(data);
        handleClose();
      }
    } catch (err: any) {
      const resp = err?.response?.data;
      if (resp && Array.isArray(resp.errors)) {
        setResult({
          dryRun: false,
          committed: false,
          totalRows: Number(resp.totalRows ?? resp.errors.length),
          validCount: Number(resp.validCount ?? 0),
          errorCount: Number(resp.errorCount ?? resp.errors.length),
          errors: resp.errors,
          errorCsv: resp.errorCsv ?? null,
        });
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={handleClose}
      title={title}
      width={780}
      destroyOnHidden
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button icon={<DownloadOutlined />} onClick={() => void handleDownloadTemplate()}>
            {tr('Download CSV Template', '下载 CSV 模板')}
          </Button>
          <Space>
            <Button onClick={handleClose}>{tr('Cancel', '取消')}</Button>
            <Button loading={loading} onClick={() => void submit(true)}>
              {tr('Dry-Run Precheck', '校验预览（Dry-Run）')}
            </Button>
            <Button
              type="primary"
              loading={loading}
              disabled={!csvText.trim() || (result !== null && result.errorCount > 0)}
              onClick={() => void submit(false)}
            >
              {tr('Confirm Import', '确认导入')}
            </Button>
          </Space>
        </div>
      }
    >
      <div className="space-y-4 pt-1">
        {subtitle && <p className="text-[12.5px] text-v4-muted m-0">{subtitle}</p>}

        {controls}

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-v4-border bg-v4-elevated px-4 py-3">
          <div className="text-[12.5px] text-v4-ink">
            {fileName
              ? tr(`Loaded file: ${fileName}`, `已载入文件：${fileName}`)
              : tr('Select a UTF-8 .csv file or paste CSV lines below', '选择 UTF-8 编码 .csv 文件，或直接在下方粘贴 CSV 内容')}
          </div>
          <div>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={handleFileChange}
            />
            <Button size="small" icon={<UploadOutlined />} onClick={() => fileRef.current?.click()}>
              {tr('Choose CSV File', '选择 CSV 文件')}
            </Button>
          </div>
        </div>

        <Input.TextArea
          rows={7}
          value={csvText}
          onChange={(e) => {
            setCsvText(e.target.value);
            if (result) setResult(null);
          }}
          placeholder={tr(
            'Paste CSV header + data rows here (UTF-8 comma-separated)...',
            '可直接粘贴 CSV 表头与数据行（UTF-8 逗号分隔）…',
          )}
          className="font-mono text-[12px]"
        />

        {result && (
          <div className="space-y-2.5">
            <Alert
              type={result.errorCount === 0 ? 'success' : 'error'}
              showIcon
              message={
                result.errorCount === 0
                  ? tr(
                      `Precheck passed (${result.validCount}/${result.totalRows} rows valid)`,
                      `校验通过：${result.validCount}/${result.totalRows} 行全部合法`,
                    )
                  : tr(
                      `Found ${result.errorCount} error row(s) (${result.validCount} valid / ${result.totalRows} total)`,
                      `发现 ${result.errorCount} 行错误（合法 ${result.validCount} / 共 ${result.totalRows} 行）`,
                    )
              }
              description={
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {result.created !== undefined && (
                    <Tag color="green">
                      {tr('New', '新增')}: {result.created}
                    </Tag>
                  )}
                  {result.updated !== undefined && (
                    <Tag color="blue">
                      {tr('Update', '更新')}: {result.updated}
                    </Tag>
                  )}
                  {result.totalQtyPlanned !== undefined && (
                    <Tag color="cyan">
                      {tr('Total Qty', '合计期初件数')}: +{result.totalQtyPlanned}
                    </Tag>
                  )}
                  {result.errorCsv && (
                    <Button
                      size="small"
                      danger
                      icon={<DownloadOutlined />}
                      onClick={() => downloadTextFile(result.errorCsv!, 'import-errors.csv')}
                    >
                      {tr('Download Error CSV', '下载错误行 CSV')}
                    </Button>
                  )}
                </div>
              }
            />

            {result.errors.length > 0 && (
              <Table
                size="small"
                pagination={{ pageSize: 5 }}
                rowKey={(r) => `${r.rowNo}-${r.code ?? r.sku ?? ''}-${r.message}`}
                dataSource={result.errors}
                columns={[
                  { title: tr('Row #', '行号'), dataIndex: 'rowNo', width: 70 },
                  {
                    title: tr('Key', '标识'),
                    width: 150,
                    render: (_, r) => (
                      <span className="font-mono text-[12px]">
                        {r.code || [r.sku, r.locationCode].filter(Boolean).join(' @ ') || '—'}
                      </span>
                    ),
                  },
                  { title: tr('Error Reason', '失败原因'), dataIndex: 'message' },
                ]}
              />
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};

export default CsvBulkImportModal;
