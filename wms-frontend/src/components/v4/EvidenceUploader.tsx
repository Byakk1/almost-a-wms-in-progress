import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Image, Spin, Tag } from 'antd';
import { CameraOutlined, FileImageOutlined, PlayCircleOutlined } from '@ant-design/icons';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';

export type EvidenceEntityType =
  | 'RECEIVING_DISCREPANCY'
  | 'RECEIVING_EXCEPTION'
  | 'RECEIVING_ORDER'
  | 'RETURN_ITEM'
  | 'VAS'
  | 'UNCLAIMED'
  | 'PACK';

export interface EvidenceRecord {
  id: string;
  warehouseId: string;
  customerId?: string | null;
  entityType: string;
  entityId: string;
  objectKey: string;
  sha256: string;
  mediaType: string;
  sizeBytes: number;
  fileName?: string | null;
  capturedAt: string;
}

interface EvidenceUploaderProps {
  warehouseId?: string;
  customerId?: string | null;
  entityType: EvidenceEntityType;
  entityId: string;
  /** When true, fetches from /portal/evidence and disables upload controls (Customer Portal). */
  readOnlyPortal?: boolean;
  readOnly?: boolean;
  onUploaded?: (record: EvidenceRecord) => void;
}

const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm']);
const MAX_SIZE_BYTES = 15 * 1024 * 1024;

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  const bytes = new Uint8Array(hashBuffer);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export const EvidenceUploader: React.FC<EvidenceUploaderProps> = ({
  warehouseId,
  customerId,
  entityType,
  entityId,
  readOnlyPortal = false,
  readOnly = false,
  onUploaded,
}) => {
  const { tr } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [items, setItems] = useState<EvidenceRecord[]>([]);
  const [signedUrls, setSignedUrls] = useState<Record<string, string>>({});

  const apiBase = readOnlyPortal ? '/portal/evidence' : '/evidence';

  const loadEvidence = useCallback(async () => {
    if (!entityId) return;
    setLoading(true);
    try {
      const res: any = await request.get(apiBase, {
        params: { entityType, entityId },
      });
      const list: EvidenceRecord[] = Array.isArray(res?.data) ? res.data : [];
      setItems(list);

      const urlEntries = await Promise.all(
        list.map(async (item) => {
          try {
            const urlRes: any = await request.get(`${apiBase}/${item.id}/url`);
            return [item.id, urlRes?.data?.url as string] as const;
          } catch {
            return [item.id, ''] as const;
          }
        }),
      );
      const nextMap: Record<string, string> = {};
      for (const [id, url] of urlEntries) {
        if (url) nextMap[id] = url;
      }
      setSignedUrls(nextMap);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [apiBase, entityType, entityId]);

  useEffect(() => {
    void loadEvidence();
  }, [loadEvidence]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!warehouseId) {
      message.error(tr('Warehouse context missing for upload', '缺少仓库信息，无法上传留证'));
      return;
    }
    if (!ALLOWED_MIMES.has(file.type)) {
      message.error(tr('Only JPG, PNG, WEBP, or MP4 files are supported', '仅支持 JPG / PNG / WEBP / MP4 格式'));
      return;
    }
    if (file.size <= 0 || file.size > MAX_SIZE_BYTES) {
      message.error(tr('File must be between 1 B and 15 MB', '单个留证文件须不超过 15 MB'));
      return;
    }

    setUploading(true);
    try {
      const arrayBuf = await file.arrayBuffer();
      const sha256 = await computeSha256Hex(arrayBuf);

      const presignRes: any = await request.post('/evidence/presign', {
        warehouseId,
        ...(customerId ? { customerId } : {}),
        entityType,
        entityId,
        mediaType: file.type,
        sizeBytes: file.size,
        fileName: file.name,
      });
      const presigned = presignRes?.data;
      if (!presigned?.uploadUrl || !presigned?.objectKey) {
        throw new Error('Presign response invalid');
      }

      const putRes = await fetch(presigned.uploadUrl, {
        method: 'PUT',
        headers: presigned.headers ?? { 'Content-Type': file.type },
        body: file,
      });
      if (!putRes.ok) {
        throw new Error(`Upload failed (${putRes.status})`);
      }

      const commitRes: any = await request.post('/evidence/commit', {
        warehouseId,
        ...(customerId ? { customerId } : {}),
        entityType,
        entityId,
        objectKey: presigned.objectKey,
        sha256,
        mediaType: file.type,
        sizeBytes: file.size,
        fileName: file.name,
      });
      const created: EvidenceRecord | undefined = commitRes?.data;
      message.success(tr('Evidence uploaded & verified (SHA-256)', '留证上传成功并已通过 SHA-256 校验'));
      if (created && onUploaded) onUploaded(created);
      await loadEvidence();
    } catch (err: any) {
      message.error(err?.message || tr('Evidence upload failed', '留证上传失败'));
    } finally {
      setUploading(false);
    }
  };

  const canUpload = !readOnlyPortal && !readOnly && Boolean(warehouseId);

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-v4-heading">
          <FileImageOutlined className="text-v4-primary" />
          <span>{tr('Photo / Video Evidence', '现场拍照 / 视频留证')}</span>
          <Tag className="v4-mono m-0">{items.length}</Tag>
        </span>
        {canUpload && (
          <>
            <input
              ref={inputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
              capture="environment"
              onChange={handleFileChange}
              style={{ display: 'none' }}
            />
            <Button
              size="small"
              icon={<CameraOutlined />}
              loading={uploading}
              onClick={() => inputRef.current?.click()}
            >
              {tr('Capture / Upload', '拍照 / 上传留证')}
            </Button>
          </>
        )}
      </div>

      {loading ? (
        <div className="py-4 text-center">
          <Spin size="small" />
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-[12px] border border-dashed border-v4-border px-3 py-3 text-center text-[12px] text-v4-muted">
          {tr('No photo/video evidence attached yet', '暂无拍照或视频留证')}
        </div>
      ) : (
        <div className="flex flex-wrap gap-2.5">
          {items.map((item) => {
            const url = signedUrls[item.id];
            const isVideo = item.mediaType.startsWith('video/');
            return (
              <div
                key={item.id}
                className="flex flex-col gap-1 rounded-[10px] border border-v4-border bg-v4-elevated p-1.5"
                style={{ width: 108 }}
              >
                {url ? (
                  isVideo ? (
                    <a
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      className="flex h-[74px] w-full flex-col items-center justify-center rounded-[6px] bg-v4-surface text-v4-primary no-underline"
                    >
                      <PlayCircleOutlined style={{ fontSize: 22 }} />
                      <span className="mt-1 text-[10px]">MP4</span>
                    </a>
                  ) : (
                    <Image
                      src={url}
                      alt={item.fileName || item.id}
                      width={94}
                      height={74}
                      style={{ objectFit: 'cover', borderRadius: 6 }}
                    />
                  )
                ) : (
                  <div className="flex h-[74px] w-full items-center justify-center rounded-[6px] bg-v4-surface text-[11px] text-v4-muted">
                    {tr('Unavailable', '加载中')}
                  </div>
                )}
                <div
                  className="truncate text-[10.5px] text-v4-muted v4-mono"
                  title={`${item.fileName || item.objectKey} · SHA256:${item.sha256.slice(0, 12)}`}
                >
                  {item.fileName || item.sha256.slice(0, 10)}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
