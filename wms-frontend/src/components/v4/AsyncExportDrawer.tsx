import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Drawer, Empty, Progress, Spin, Tag } from 'antd';
import { DownloadOutlined, RedoOutlined, ReloadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import axios from 'axios';
import request from '../../utils/request';
import { useAuthStore } from '../../store/auth';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';

interface ExportJobRow {
  id: string;
  jobNo: string;
  entityType: string;
  fileFormat?: string;
  fileName: string;
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | string;
  totalMatched?: number;
  rowCount: number;
  fileSizeBytes?: number | null;
  errorMessage?: string | null;
  createdAt: string;
  startedAt?: string | null;
  completedAt?: string | null;
  expiresAt?: string | null;
}

export interface AsyncExportDrawerProps {
  open: boolean;
  onClose: () => void;
  apiPrefix?: string;
}

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function fallbackMimeForName(fileName: string, fileFormat?: string): string {
  const fmt = (fileFormat || fileName.split('.').pop() || '').toUpperCase();
  switch (fmt) {
    case 'XLSX':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case 'PDF':
      return 'application/pdf';
    case 'ZIP':
      return 'application/zip';
    default:
      return 'text/csv;charset=utf-8';
  }
}

export const AsyncExportDrawer: React.FC<AsyncExportDrawerProps> = ({
  open,
  onClose,
  apiPrefix,
}) => {
  const { tr } = useI18n();
  const role = useAuthStore((s) => s.userInfo?.role);
  const resolvedPrefix = apiPrefix ?? (role === 'CUSTOMER' ? '/portal/exports' : '/exports');

  const [jobs, setJobs] = useState<ExportJobRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const loadJobs = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res: any = await request.get(`${resolvedPrefix}/jobs`);
        setJobs(Array.isArray(res?.data) ? res.data : []);
      } catch {
        // handled by interceptor
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [resolvedPrefix],
  );

  const hasActiveJobs = useMemo(
    () => jobs.some((j) => j.status === 'PENDING' || j.status === 'PROCESSING'),
    [jobs],
  );

  useEffect(() => {
    if (open) void loadJobs();
  }, [open, loadJobs]);

  // Poll every 3s while drawer is open and at least one job is PENDING or PROCESSING.
  useEffect(() => {
    if (!open || !hasActiveJobs) return;
    const timer = window.setInterval(() => {
      void loadJobs(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [open, hasActiveJobs, loadJobs]);

  useEffect(() => {
    const onUpdated = () => {
      if (open) void loadJobs(true);
    };
    window.addEventListener('cherry-wms:exports-updated', onUpdated);
    return () => window.removeEventListener('cherry-wms:exports-updated', onUpdated);
  }, [open, loadJobs]);

  const handleDownload = async (job: ExportJobRow) => {
    setDownloadingId(job.id);
    try {
      const token = useAuthStore.getState().token;
      const baseURL = import.meta.env.VITE_API_URL || '/api/v1';
      const resp = await axios.get(`${baseURL}${resolvedPrefix}/jobs/${job.id}/download`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        responseType: 'blob',
      });
      const contentType =
        (typeof resp.headers?.['content-type'] === 'string' && resp.headers['content-type']) ||
        fallbackMimeForName(job.fileName, job.fileFormat);
      const blob = new Blob([resp.data], { type: contentType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = job.fileName || `${job.jobNo}.${(job.fileFormat || 'csv').toLowerCase()}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      message.success(tr(`Downloaded ${job.fileName}`, `已下载 ${job.fileName}`));
    } catch {
      message.error(tr('Failed to download export file', '导出文件下载失败，若已过期请点击重试重新生成'));
    } finally {
      setDownloadingId(null);
    }
  };

  const handleRetry = async (job: ExportJobRow) => {
    setRetryingId(job.id);
    try {
      await request.post(`${resolvedPrefix}/jobs/${job.id}/retry`);
      message.success(tr(`Re-queued ${job.jobNo}`, `已重新提交导出任务 ${job.jobNo}`));
      await loadJobs(true);
    } catch {
      // handled by interceptor
    } finally {
      setRetryingId(null);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={560}
      title={tr('Async Export & Task Center', '异步导出任务中心')}
      extra={
        <Button icon={<ReloadOutlined />} onClick={() => void loadJobs()} loading={loading}>
          {tr('Refresh', '刷新')}
        </Button>
      }
    >
      <Spin spinning={loading}>
        {jobs.length === 0 ? (
          <Empty description={tr('No export jobs yet', '暂无导出任务')} />
        ) : (
          <div className="space-y-3">
            {jobs.map((job) => {
              const isActive = job.status === 'PENDING' || job.status === 'PROCESSING';
              const isExpired = Boolean(job.expiresAt && dayjs(job.expiresAt).isBefore(dayjs()));
              const pct =
                job.status === 'COMPLETED'
                  ? 100
                  : job.totalMatched && job.totalMatched > 0
                    ? Math.min(99, Math.round((job.rowCount / job.totalMatched) * 100))
                    : job.status === 'PROCESSING'
                      ? 20
                      : 5;
              const statusColor =
                job.status === 'COMPLETED'
                  ? 'green'
                  : job.status === 'FAILED'
                    ? 'red'
                    : job.status === 'PROCESSING'
                      ? 'processing'
                      : 'blue';

              return (
                <div
                  key={job.id}
                  className="rounded-[14px] p-3.5 border border-v4-border space-y-2"
                  style={{ backgroundColor: 'var(--bg-elevated)' }}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[12.5px] font-bold text-v4-heading">
                          {job.jobNo}
                        </span>
                        <Tag color={statusColor}>{job.status}</Tag>
                        {job.fileFormat && <Tag>{job.fileFormat}</Tag>}
                        {isExpired && <Tag color="orange">{tr('Expired', '已过期')}</Tag>}
                      </div>
                      <div className="text-[12.5px] text-v4-ink truncate mt-0.5">{job.fileName}</div>
                      <div className="text-[11px] text-v4-muted mt-0.5 tabular-nums">
                        {isActive && job.totalMatched
                          ? tr(
                              `${job.rowCount} / ${job.totalMatched} rows`,
                              `已处理 ${job.rowCount} / 预计 ${job.totalMatched} 条`,
                            )
                          : tr(`${job.rowCount} rows`, `共 ${job.rowCount} 条`)}
                        {job.fileSizeBytes ? ` · ${formatBytes(job.fileSizeBytes)}` : ''} ·{' '}
                        {dayjs(job.createdAt).format('YYYY-MM-DD HH:mm:ss')}
                      </div>
                      {job.errorMessage && (
                        <div className="text-[11.5px] text-red-500 mt-1 break-words">
                          {job.errorMessage}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {(job.status === 'FAILED' || isExpired) && (
                        <Button
                          size="small"
                          icon={<RedoOutlined />}
                          loading={retryingId === job.id}
                          onClick={() => void handleRetry(job)}
                        >
                          {isExpired ? tr('Regenerate', '重新生成') : tr('Retry', '重试')}
                        </Button>
                      )}
                      <Button
                        type="primary"
                        size="small"
                        icon={<DownloadOutlined />}
                        disabled={job.status !== 'COMPLETED' || isExpired}
                        loading={downloadingId === job.id}
                        onClick={() => void handleDownload(job)}
                      >
                        {tr('Download', '下载')}
                      </Button>
                    </div>
                  </div>

                  {isActive && (
                    <Progress
                      percent={pct}
                      size="small"
                      status="active"
                      showInfo={Boolean(job.totalMatched)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Spin>
    </Drawer>
  );
};

export default AsyncExportDrawer;
