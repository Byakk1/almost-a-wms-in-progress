import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Button, Select, Space, Switch, Tag } from 'antd';
import {
  CameraOutlined,
  CheckCircleOutlined,
  DisconnectOutlined,
  LockOutlined,
  UsbOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import {
  isWebSerialSupported,
  WebSerialScaleSession,
  type ScaleReading,
} from '../../utils/webSerialScale';

export interface CaptureOrderOverride {
  warehouseId?: string | null;
  orderId?: string | null;
  orderNo?: string | null;
}

export interface PackingHardwareBarHandle {
  capturePhotoIfReady: (overrideOrder?: CaptureOrderOverride) => Promise<boolean>;
}

interface PackingHardwareBarProps {
  warehouseId?: string | null;
  orderId?: string | null;
  orderNo?: string | null;
  onWeightReading: (weightKg: number, reading: ScaleReading) => void;
  /** PRD-403: Invoked when the parcel is removed from the USB scale (0.000 kg tare frame). */
  onTareReset?: () => void;
  onScaleLockChange?: (locked: boolean, scaleWeightKg: number | null) => void;
  onEvidenceUploaded?: (file: { id: string; mediaType: string; fileName: string }) => void;
}

async function sha256Hex(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const PackingHardwareBar = React.forwardRef<PackingHardwareBarHandle, PackingHardwareBarProps>(
  ({ warehouseId, orderId, orderNo, onWeightReading, onTareReset, onScaleLockChange, onEvidenceUploaded }, ref) => {
    const { tr } = useI18n();

    // WebSerial USB Scale state
    const scaleSessionRef = useRef<WebSerialScaleSession | null>(null);
    const [scaleConnected, setScaleConnected] = useState(false);
    const [baudRate, setBaudRate] = useState<number>(9600);
    const [lastReading, setLastReading] = useState<ScaleReading | null>(null);
    const [lockWeight, setLockWeight] = useState<boolean>(false);
    const lockWeightRef = useRef<boolean>(false);
    const onWeightReadingRef = useRef(onWeightReading);
    const onTareResetRef = useRef(onTareReset);
    const onScaleLockChangeRef = useRef(onScaleLockChange);
    lockWeightRef.current = lockWeight;
    onWeightReadingRef.current = onWeightReading;
    onTareResetRef.current = onTareReset;
    onScaleLockChangeRef.current = onScaleLockChange;

    const showSimControls =
      !isWebSerialSupported() ||
      import.meta.env.DEV ||
      (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('sim') === '1');

    // WebRTC Camera state
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const recorderRef = useRef<MediaRecorder | null>(null);
    const recordTimerRef = useRef<number | null>(null);
    const [cameraOn, setCameraOn] = useState(false);
    const [autoSnapOnPack, setAutoSnapOnPack] = useState(true);
    const [uploadingEvidence, setUploadingEvidence] = useState(false);
    const [recordingSecs, setRecordingSecs] = useState<number | null>(null);
    const [capturedCount, setCapturedCount] = useState(0);

    const clearRecordTimer = useCallback(() => {
      if (recordTimerRef.current !== null) {
        window.clearInterval(recordTimerRef.current);
        recordTimerRef.current = null;
      }
    }, []);

    const stopCamera = useCallback(() => {
      clearRecordTimer();
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      setCameraOn(false);
      setRecordingSecs(null);
    }, [clearRecordTimer]);

    const handleScaleCallbacks = useCallback(
      () => ({
        onReading: (reading: ScaleReading) => {
          setLastReading(reading);
          // PRD-403: Only push weight into form & lock when reading is stable (prevents locking transient motion)
          if (reading.stable) {
            onWeightReadingRef.current(reading.weightKg, reading);
            if (lockWeightRef.current) {
              onScaleLockChangeRef.current?.(true, reading.weightKg);
            }
          }
        },
        onTareReset: () => {
          setLastReading(null);
          onTareResetRef.current?.();
          onScaleLockChangeRef.current?.(lockWeightRef.current, null);
        },
        onDisconnect: () => {
          setScaleConnected(false);
          setLastReading(null);
          onScaleLockChangeRef.current?.(false, null);
        },
      }),
      [],
    );

    useEffect(() => {
      // PRD-403: Silently reconnect previously authorized WebSerial scale port on page load.
      let cancelled = false;
      const session = new WebSerialScaleSession();
      void session.autoReconnect(baudRate, handleScaleCallbacks()).then((ok) => {
        if (cancelled) {
          if (ok) void session.disconnect();
          return;
        }
        if (ok) {
          scaleSessionRef.current = session;
          setScaleConnected(true);
        }
      });
      return () => {
        cancelled = true;
        void scaleSessionRef.current?.disconnect();
        scaleSessionRef.current = null;
        stopCamera();
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [stopCamera]);

    useEffect(() => {
      if (cameraOn && videoRef.current && streamRef.current) {
        videoRef.current.srcObject = streamRef.current;
        void videoRef.current.play().catch(() => undefined);
      }
    }, [cameraOn]);

    const handleConnectScale = async () => {
      if (scaleConnected) {
        await scaleSessionRef.current?.disconnect();
        scaleSessionRef.current = null;
        setScaleConnected(false);
        setLastReading(null);
        onScaleLockChange?.(false, null);
        return;
      }
      try {
        const session = new WebSerialScaleSession();
        await session.connect(baudRate, handleScaleCallbacks());
        scaleSessionRef.current = session;
        setScaleConnected(true);
        message.success(tr('USB scale connected via WebSerial', 'USB 电子秤已通过 WebSerial 连接'));
      } catch (err: any) {
        message.error(err?.message || tr('Failed to open serial scale port', '连接电子秤串口失败'));
      }
    };

    const handleSimulateScale = () => {
      const simulatedKg = Number((0.45 + Math.random() * 1.8).toFixed(3));
      const reading: ScaleReading = {
        weightKg: simulatedKg,
        weightLb: Number((simulatedKg / 0.45359237).toFixed(3)),
        weightOz: Number(((simulatedKg / 0.45359237) * 16).toFixed(2)),
        rawValue: simulatedKg,
        unit: 'kg',
        stable: true,
        isZero: false,
        rawLine: `ST,GS,+ ${simulatedKg.toFixed(3)} kg`,
        timestamp: Date.now(),
      };
      setLastReading(reading);
      onWeightReadingRef.current(reading.weightKg, reading);
      if (lockWeightRef.current) {
        onScaleLockChangeRef.current?.(true, reading.weightKg);
      }
    };

    const handleSimulateTare = () => {
      setLastReading(null);
      onTareResetRef.current?.();
      onScaleLockChangeRef.current?.(lockWeightRef.current, null);
    };

    const handleToggleLock = (checked: boolean) => {
      lockWeightRef.current = checked;
      setLockWeight(checked);
      onScaleLockChangeRef.current?.(checked, lastReading?.stable ? lastReading.weightKg : null);
    };

    const uploadEvidenceBlob = useCallback(
      async (
        blob: Blob,
        mediaType: 'image/webp' | 'image/jpeg' | 'video/webm',
        ext: string,
        overrideOrder?: CaptureOrderOverride,
      ) => {
        const targetWarehouseId = overrideOrder?.warehouseId ?? warehouseId;
        const targetOrderId = overrideOrder?.orderId ?? orderId;
        const targetOrderNo = overrideOrder?.orderNo ?? orderNo;
        if (!targetWarehouseId || !targetOrderId) {
          message.warning(
            tr('Select or scan an order first before attaching packing evidence', '请先选中或扫描出库单再上传装箱留证'),
          );
          return false;
        }
        setUploadingEvidence(true);
        try {
          const sha256 = await sha256Hex(blob);
          const fileName = `${(targetOrderNo || targetOrderId).replace(/[^a-zA-Z0-9._-]/g, '_')}-pack-${Date.now()}.${ext}`;
          const presignRes: any = await request.post('/evidence/presign', {
            warehouseId: targetWarehouseId,
            entityType: 'PACK',
            entityId: targetOrderId,
            mediaType,
            sizeBytes: blob.size,
            fileName,
          });
          const presigned = presignRes?.data;
          if (!presigned?.uploadUrl || !presigned?.objectKey) {
            throw new Error('Presign response missing uploadUrl');
          }

          const putResp = await fetch(presigned.uploadUrl, {
            method: presigned.method || 'PUT',
            headers: {
              ...(presigned.headers || {}),
              'Content-Type': mediaType,
            },
            body: blob,
          });
          if (!putResp.ok) {
            throw new Error(`Upload failed (HTTP ${putResp.status})`);
          }

          const commitRes: any = await request.post('/evidence/commit', {
            warehouseId: targetWarehouseId,
            entityType: 'PACK',
            entityId: targetOrderId,
            objectKey: presigned.objectKey,
            sha256,
            mediaType,
            sizeBytes: blob.size,
            fileName,
            note: 'Captured via browser WebRTC packing camera (PRD-311)',
          });
          const committed = commitRes?.data;
          setCapturedCount((c) => c + 1);
          onEvidenceUploaded?.({
            id: committed?.id ?? '',
            mediaType,
            fileName,
          });
          message.success(
            tr(
              `Packing evidence uploaded (${Math.round(blob.size / 1024)} KB)`,
              `装箱留证已上传绑定订单（${Math.round(blob.size / 1024)} KB）`,
            ),
          );
          return true;
        } catch (err: any) {
          message.error(err?.message || tr('Packing evidence upload failed', '装箱留证上传失败'));
          return false;
        } finally {
          setUploadingEvidence(false);
        }
      },
      [warehouseId, orderId, orderNo, onEvidenceUploaded, tr],
    );

    const handleToggleCamera = async () => {
      if (cameraOn) {
        stopCamera();
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        message.error(tr('Browser camera API (WebRTC) is unavailable', '当前浏览器不支持 WebRTC 摄像头调用'));
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        streamRef.current = stream;
        setCameraOn(true);
      } catch (err: any) {
        message.error(err?.message || tr('Camera permission denied or no camera found', '无法打开摄像头，请检查权限'));
      }
    };

    const handleSnapPhoto = useCallback(
      async (overrideOrder?: CaptureOrderOverride): Promise<boolean> => {
        const video = videoRef.current;
        if (!video || !cameraOn || video.videoWidth === 0) return false;
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) return false;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        const watermarkLabel = overrideOrder?.orderNo || overrideOrder?.orderId || orderNo || orderId || 'PACK';
        // Stamp order number + UTC timestamp watermark onto evidence photo
        ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
        ctx.fillRect(12, canvas.height - 42, Math.min(canvas.width - 24, 480), 30);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 16px monospace';
        ctx.fillText(
          `${watermarkLabel} · ${new Date().toISOString().replace('T', ' ').slice(0, 19)}Z`,
          20,
          canvas.height - 21,
        );

        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.86));
        if (!blob) return false;
        return uploadEvidenceBlob(blob, 'image/webp', 'webp', overrideOrder);
      },
      [cameraOn, orderId, orderNo, uploadEvidenceBlob],
    );

    const handleRecord10sClip = async () => {
      if (!streamRef.current || !cameraOn) return;
      if (recordingSecs !== null) {
        clearRecordTimer();
        recorderRef.current?.stop();
        return;
      }
      if (typeof MediaRecorder === 'undefined') {
        message.error(tr('MediaRecorder is unavailable in this browser', '当前浏览器不支持视频录制'));
        return;
      }
      const chunks: BlobPart[] = [];
      const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp8') ? 'video/webm;codecs=vp8' : 'video/webm';
      const rec = new MediaRecorder(streamRef.current, { mimeType: mime, videoBitsPerSecond: 1_200_000 });
      recorderRef.current = rec;
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      rec.onstop = () => {
        clearRecordTimer();
        setRecordingSecs(null);
        const blob = new Blob(chunks, { type: 'video/webm' });
        if (blob.size > 0) {
          void uploadEvidenceBlob(blob, 'video/webm', 'webm');
        }
      };
      rec.start();
      setRecordingSecs(10);
      let left = 10;
      clearRecordTimer();
      recordTimerRef.current = window.setInterval(() => {
        left -= 1;
        if (left <= 0) {
          clearRecordTimer();
          if (rec.state !== 'inactive') rec.stop();
        } else {
          setRecordingSecs(left);
        }
      }, 1000);
    };

    useImperativeHandle(
      ref,
      () => ({
        capturePhotoIfReady: async (overrideOrder?: CaptureOrderOverride) => {
          if (!cameraOn || !autoSnapOnPack) return false;
          return handleSnapPhoto(overrideOrder);
        },
      }),
      [cameraOn, autoSnapOnPack, handleSnapPhoto],
    );

    return (
      <div className="rounded-xl border border-v4-border bg-v4-elevated p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] font-bold text-v4-heading">
              {tr('Hardware Bench (Zero-Client)', '零客户端硬件协同')}
            </span>
            <Select
              size="small"
              value={baudRate}
              onChange={setBaudRate}
              disabled={scaleConnected}
              style={{ width: 88 }}
              options={[
                { value: 9600, label: '9600' },
                { value: 4800, label: '4800' },
                { value: 19200, label: '19200' },
              ]}
            />
            <Button
              size="small"
              type={scaleConnected ? 'default' : 'primary'}
              danger={scaleConnected}
              icon={scaleConnected ? <DisconnectOutlined /> : <UsbOutlined />}
              onClick={() => void handleConnectScale()}
            >
              {scaleConnected ? tr('Disconnect Scale', '断开电子秤') : tr('Connect USB Scale', '连接 USB 电子秤')}
            </Button>
            {showSimControls && (
              <>
                <Button size="small" onClick={handleSimulateScale}>
                  {tr('Simulate Scale', '模拟秤重')}
                </Button>
                {lastReading && (
                  <Button size="small" onClick={handleSimulateTare}>
                    {tr('Tare 0 kg', '去皮清零')}
                  </Button>
                )}
              </>
            )}
            {lastReading && (
              <Tag color={lastReading.stable ? 'green' : 'gold'} className="v4-mono">
                {lastReading.weightKg.toFixed(3)} kg / {lastReading.weightLb.toFixed(2)} lb
                {!lastReading.stable ? ` (${tr('Stabilizing', '稳定中')}…)` : ''}
              </Tag>
            )}
            <Space size={4} className="text-[11.5px] text-v4-muted">
              <LockOutlined />
              <span>{tr('Lock Scale Wt', '锁秤防改小')}</span>
              <Switch size="small" checked={lockWeight} onChange={handleToggleLock} />
            </Space>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="small"
              icon={<CameraOutlined />}
              type={cameraOn ? 'default' : 'dashed'}
              onClick={() => void handleToggleCamera()}
            >
              {cameraOn ? tr('Close Camera', '关闭摄像头') : tr('Packing Camera', '开启装箱留证摄像头')}
            </Button>
            {cameraOn && (
              <>
                <Button
                  size="small"
                  type="primary"
                  loading={uploadingEvidence}
                  disabled={!orderId}
                  onClick={() => void handleSnapPhoto()}
                >
                  {tr('Snap Photo', '抓拍装箱照')}
                </Button>
                <Button
                  size="small"
                  danger={recordingSecs !== null}
                  icon={<VideoCameraOutlined />}
                  loading={uploadingEvidence}
                  disabled={!orderId}
                  onClick={() => void handleRecord10sClip()}
                >
                  {recordingSecs !== null
                    ? tr(`Stop (${recordingSecs}s)`, `停止 (${recordingSecs}s)`)
                    : tr('Record 10s', '录 10s 视频')}
                </Button>
                <Space size={4} className="text-[11.5px] text-v4-muted">
                  <span>{tr('Auto-Snap', '完单自动抓拍')}</span>
                  <Switch size="small" checked={autoSnapOnPack} onChange={setAutoSnapOnPack} />
                </Space>
              </>
            )}
            {capturedCount > 0 && (
              <Tag icon={<CheckCircleOutlined />} color="success">
                {tr(`${capturedCount} saved`, `已留证 ${capturedCount}`)}
              </Tag>
            )}
          </div>
        </div>

        {cameraOn && (
          <div className="flex items-center gap-3">
            <video
              ref={videoRef}
              autoPlay
              muted
              playsInline
              className="h-[110px] w-[196px] rounded-lg border border-v4-border bg-black object-cover"
            />
            <div className="text-[11.5px] text-v4-muted space-y-1">
              <div>
                {tr(
                  'Live WebRTC packing workbench feed. Photos/clips are watermarked with order no + UTC timestamp and uploaded directly to S3 Evidence.',
                  '实时 WebRTC 装箱监控画面。抓拍照片自动叠加单号与 UTC 时间戳，直传 S3 留证库并同步货主门户回看。',
                )}
              </div>
              {!orderId && (
                <Tag color="amber">{tr('Waiting for active order to bind evidence', '等待扫描出库单后绑定留证')}</Tag>
              )}
            </div>
          </div>
        )}
      </div>
    );
  },
);

PackingHardwareBar.displayName = 'PackingHardwareBar';
export default PackingHardwareBar;
