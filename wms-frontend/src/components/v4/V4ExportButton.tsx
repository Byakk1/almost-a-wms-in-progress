import React, { useState } from 'react';
import { Button, Popover, Radio, Space } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import request from '../../utils/request';
import { useAuthStore } from '../../store/auth';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';

export type ExportEntityTypeFE =
  | 'OUTBOUND_ORDER'
  | 'INVENTORY_STOCK'
  | 'INVENTORY_FLOW'
  | 'STOCK_COUNT'
  | 'OUTBOUND_EXCEPTION'
  | 'REPORT'
  | 'BILL'
  | 'ACCOUNT_FLOW'
  | 'PAYMENT_RECEIPTS'
  | 'ORDER_LABEL_BATCH';

export interface V4ExportModeOption {
  value: string;
  label: string;
}

export type ExportFileFormatFE = 'XLSX' | 'CSV' | 'PDF' | 'ZIP';

export interface V4ExportButtonProps {
  entityType: ExportEntityTypeFE;
  filters?: Record<string, unknown>;
  selectedIds?: string[];
  options?: Record<string, unknown>;
  modeOptions?: V4ExportModeOption[];
  modeOptionKey?: string;
  defaultMode?: string;
  supportedFormats?: ExportFileFormatFE[];
  defaultFormat?: ExportFileFormatFE;
  apiPrefix?: string;
  label?: string;
  size?: 'small' | 'middle' | 'large';
  type?: 'default' | 'primary' | 'dashed' | 'link' | 'text';
  disabled?: boolean;
  onSubmitted?: (job: { id: string; jobNo: string; totalMatched?: number }) => void;
}

export const V4ExportButton: React.FC<V4ExportButtonProps> = ({
  entityType,
  filters,
  selectedIds = [],
  options,
  modeOptions,
  modeOptionKey = 'mode',
  defaultMode,
  supportedFormats = ['XLSX', 'CSV'],
  defaultFormat = 'XLSX',
  apiPrefix,
  label,
  size = 'middle',
  type = 'default',
  disabled = false,
  onSubmitted,
}) => {
  const { tr } = useI18n();
  const role = useAuthStore((s) => s.userInfo?.role);
  const resolvedPrefix = apiPrefix ?? (role === 'CUSTOMER' ? '/portal/exports' : '/exports');

  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<'ALL' | 'SELECTED'>('ALL');
  const [fileFormat, setFileFormat] = useState<ExportFileFormatFE>(
    supportedFormats.includes(defaultFormat) ? defaultFormat : supportedFormats[0] ?? 'XLSX',
  );
  const [selectedMode, setSelectedMode] = useState<string>(
    defaultMode ?? modeOptions?.[0]?.value ?? '',
  );
  const [submitting, setSubmitting] = useState(false);

  const hasSelection = selectedIds.length > 0;

  const handleSubmit = async () => {
    setSubmitting(true);
    try {
      const mergedOptions: Record<string, unknown> = { ...(options ?? {}) };
      if (modeOptions?.length && selectedMode) {
        mergedOptions[modeOptionKey] = selectedMode;
      }

      const res: any = await request.post(`${resolvedPrefix}/jobs`, {
        entityType,
        fileFormat,
        filters: scope === 'SELECTED' && hasSelection ? undefined : filters,
        selectedIds: scope === 'SELECTED' && hasSelection ? selectedIds : undefined,
        options: Object.keys(mergedOptions).length > 0 ? mergedOptions : undefined,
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
      setOpen(false);
      if (job?.id) onSubmitted?.(job);
    } catch {
      // handled by global request interceptor (400 / 403 / 429)
    } finally {
      setSubmitting(false);
    }
  };

  const content = (
    <div className="w-[260px] space-y-3">
      {hasSelection && (
        <div>
          <div className="text-[12px] font-semibold mb-1.5 text-v4-heading">
            {tr('Export Scope', '导出范围')}
          </div>
          <Radio.Group value={scope} onChange={(e) => setScope(e.target.value)} className="w-full">
            <Space direction="vertical" size={4}>
              <Radio value="ALL">{tr('All Filtered Results', '全部筛选结果')}</Radio>
              <Radio value="SELECTED">
                {tr(`Selected Only (${selectedIds.length})`, `仅已勾选（${selectedIds.length} 条）`)}
              </Radio>
            </Space>
          </Radio.Group>
        </div>
      )}

      {modeOptions && modeOptions.length > 0 && (
        <div>
          <div className="text-[12px] font-semibold mb-1.5 text-v4-heading">
            {tr('Export Granularity', '导出维度')}
          </div>
          <Radio.Group
            value={selectedMode}
            onChange={(e) => setSelectedMode(e.target.value)}
            className="w-full"
          >
            <Space direction="vertical" size={4}>
              {modeOptions.map((opt) => (
                <Radio key={opt.value} value={opt.value}>
                  {opt.label}
                </Radio>
              ))}
            </Space>
          </Radio.Group>
        </div>
      )}

      <div>
        <div className="text-[12px] font-semibold mb-1.5 text-v4-heading">
          {tr('File Format', '文件格式')}
        </div>
        <Radio.Group
          optionType="button"
          buttonStyle="solid"
          size="small"
          value={fileFormat}
          onChange={(e) => setFileFormat(e.target.value)}
          options={supportedFormats.map((fmt) => ({
            value: fmt,
            label:
              fmt === 'XLSX'
                ? 'Excel (.xlsx)'
                : fmt === 'PDF'
                  ? 'PDF (.pdf)'
                  : fmt === 'ZIP'
                    ? 'ZIP (.zip)'
                    : 'CSV (.csv)',
          }))}
        />
      </div>

      <div className="flex justify-end gap-2 pt-1">
        <Button size="small" onClick={() => setOpen(false)}>
          {tr('Cancel', '取消')}
        </Button>
        <Button
          type="primary"
          size="small"
          icon={<DownloadOutlined />}
          loading={submitting}
          onClick={() => void handleSubmit()}
        >
          {tr('Start Export', '提交导出')}
        </Button>
      </div>
    </div>
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) setOpen(false);
        else {
          setScope(hasSelection ? 'SELECTED' : 'ALL');
          setOpen(true);
        }
      }}
      trigger="click"
      placement="bottomRight"
      content={content}
      title={tr('Async Export Options', '异步导出选项')}
    >
      <Button
        type={type}
        size={size}
        icon={<DownloadOutlined />}
        disabled={disabled}
      >
        {label ?? tr('Export', '导出')}
      </Button>
    </Popover>
  );
};

export default V4ExportButton;
