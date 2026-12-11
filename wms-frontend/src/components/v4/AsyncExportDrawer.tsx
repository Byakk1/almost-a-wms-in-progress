import React, { useCallback, useEffect, useState } from 'react';
import { Button, Drawer, Empty, Spin, Tag } from 'antd';
import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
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
  fileName: string;
  status: string;
  rowCount: number;
  errorMessage?: string | null;
  createdAt: string;
  completedAt?: string | null;
}

export interface AsyncExportDrawerProps {
  open: boolean;
  onClose: () => void;
}

export const AsyncExportDrawer: React.FC<AsyncExportDrawerProps> = ({ open, onClose }) => {
  const { tr } = useI18n();
  const [jobs, setJobs] = useState<ExportJobRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const loadJobs = useCallback(async () => {
    setLoading(true);
    try {
      const res: any = await request.get('/exports/jobs');
      setJobs(Array.isArray(res?.data) ? res.data : []);
    } catch {
      // handled by interceptor
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) loadJobs();
  }, [open, loadJobs]);

  useEffect(() => {
    const onUpdated = () => {
      if (open) loadJobs();
    };
    window.addEventListener('cherry-wms:exports-updated', onUpdated);
    return () => window.removeEventListener('cherry-wms:exports-updated', onUpdated);
  }, [open, loadJobs]);

  const handleDownload = async (job: ExportJobRow) => {
    setDownloadingId(job.id);
    try {
      const token = useAuthStore.getState().token;
      const baseURL = import.meta.env.VITE_API_URL || '/api/v1';
      const resp = await axios.get(`${baseURL}/exports/jobs/${job.id}/download`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        responseType: 'blob',
      });
      const blob = new Blob([resp.data], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = job.fileName || `${job.jobNo}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      message.success(tr(`Downloaded ${job.fileName}`, `已下载 ${job.fileName}`));
    } catch {
      message.error(tr('Failed to download export file', '导出文件下载失败'));
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={520}
      title={tr('Async Export Download Center', '异步导出下载中心')}
      extra={
        <Button icon={<ReloadOutlined />} onClick={loadJobs} loading={loading}>
          {tr('Refresh', '刷新')}
        </Button>
      }
    >
      <Spin spinning={loading}>
        {jobs.length === 0 ? (
          <Empty description={tr('No export jobs yet', '暂无导出任务')} />
        ) : (
          <div className="space-y-3">
            {jobs.map((job) => (
              <div
                key={job.id}
                className="flex items-center justify-between gap-3 rounded-[14px] p-3.5 border border-v4-border"
                style={{ backgroundColor: 'var(--bg-elevated)' }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[12.5px] font-bold text-v4-heading">
                      {job.jobNo}
                    </span>
                    <Tag color={job.status === 'COMPLETED' ? 'green' : job.status === 'FAILED' ? 'red' : 'blue'}>
                      {job.status}
                    </Tag>
                  </div>
                  <div className="text-[12.5px] text-v4-ink truncate mt-0.5">{job.fileName}</div>
                  <div className="text-[11px] text-v4-muted mt-0.5 tabular-nums">
                    {tr(`${job.rowCount} rows`, `共 ${job.rowCount} 条`)} ·{' '}
                    {dayjs(job.createdAt).format('YYYY-MM-DD HH:mm:ss')}
                  </div>
                </div>
                <Button
                  type="primary"
                  size="small"
                  icon={<DownloadOutlined />}
                  disabled={job.status !== 'COMPLETED'}
                  loading={downloadingId === job.id}
                  onClick={() => handleDownload(job)}
                >
                  {tr('Download', '下载')}
                </Button>
              </div>
            ))}
          </div>
        )}
      </Spin>
    </Drawer>
  );
};

export default AsyncExportDrawer;
