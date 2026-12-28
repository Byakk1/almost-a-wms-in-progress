import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Modal, Tag } from 'antd';
import { CameraOutlined } from '@ant-design/icons';
import { useI18n } from '../../i18n';

interface CameraBarcodeModalProps {
  open: boolean;
  title?: string;
  onDetected: (code: string) => void;
  onClose: () => void;
}

interface NativeBarcodeDetector {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue?: string }>>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (options?: { formats?: string[] }) => NativeBarcodeDetector;
  }
}

const SUPPORTED_FORMATS = [
  'code_128',
  'code_39',
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'qr_code',
  'data_matrix',
  'itf',
];

const CameraBarcodeModal: React.FC<CameraBarcodeModalProps> = ({ open, title, onDetected, onClose }) => {
  const { tr } = useI18n();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [engine, setEngine] = useState<'native' | 'zxing' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    let rafId = 0;
    let stream: MediaStream | null = null;
    let zxingStop: (() => void) | null = null;

    const cleanup = () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      if (zxingStop) {
        try {
          zxingStop();
        } catch {
          // ignore
        }
        zxingStop = null;
      }
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        stream = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };

    const start = async () => {
      setError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setError(tr('Camera API unavailable in this browser/context (requires HTTPS or localhost).', '当前浏览器环境不支持摄像头调用（需 HTTPS 或 localhost）。'));
        return;
      }

      // 1. Try native BarcodeDetector first (hardware-accelerated on Android Chrome / Edge / macOS)
      if (typeof window !== 'undefined' && typeof window.BarcodeDetector === 'function') {
        try {
          const detector = new window.BarcodeDetector({ formats: SUPPORTED_FORMATS });
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: false,
          });
          if (cancelled) {
            cleanup();
            return;
          }
          setEngine('native');
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            await videoRef.current.play();
          }
          const scanLoop = async () => {
            if (cancelled) return;
            const video = videoRef.current;
            if (video && video.readyState >= 2) {
              try {
                const hits = await detector.detect(video);
                const val = hits.find((h) => h.rawValue?.trim())?.rawValue?.trim();
                if (val && !cancelled) {
                  cleanup();
                  onDetectedRef.current(val);
                  return;
                }
              } catch {
                // frame detect hiccup; continue scanning
              }
            }
            rafId = window.requestAnimationFrame(() => {
              void scanLoop();
            });
          };
          rafId = window.requestAnimationFrame(() => {
            void scanLoop();
          });
          return;
        } catch {
          // Fall through to @zxing/browser
          if (stream) {
            stream.getTracks().forEach((t) => t.stop());
            stream = null;
          }
        }
      }

      // 2. Fallback: @zxing/browser (works across Firefox, Safari, iOS, desktop browsers)
      try {
        const { BrowserMultiFormatReader } = await import('@zxing/browser');
        if (cancelled || !videoRef.current) return;
        setEngine('zxing');
        const reader = new BrowserMultiFormatReader();
        const controls = await reader.decodeFromConstraints(
          { video: { facingMode: { ideal: 'environment' } } },
          videoRef.current,
          (result) => {
            const text = result?.getText()?.trim();
            if (text && !cancelled) {
              cleanup();
              onDetectedRef.current(text);
            }
          },
        );
        zxingStop = () => controls.stop();
        if (cancelled) cleanup();
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : tr('Unable to start camera barcode scanner. Check camera permission.', '无法启动摄像头扫码，请检查摄像头权限。'),
          );
        }
      }
    };

    void start();
    return cleanup;
  }, [open, tr]);

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={
        <Button onClick={onClose}>
          {tr('Close Scanner', '关闭扫码')}
        </Button>
      }
      title={
        <span className="inline-flex items-center gap-2">
          <CameraOutlined />
          <span>{title || tr('Camera Barcode Scanner', '摄像头条码 / GS1-128 扫描')}</span>
          {engine && (
            <Tag color={engine === 'native' ? 'green' : 'blue'}>
              {engine === 'native' ? 'BarcodeDetector' : 'ZXing'}
            </Tag>
          )}
        </span>
      }
      destroyOnClose
    >
      <div className="space-y-3">
        {error && <Alert type="error" showIcon message={error} />}
        <div className="relative overflow-hidden rounded-xl border border-v4-border bg-black">
          <video ref={videoRef} autoPlay muted playsInline className="h-[280px] w-full object-cover" />
          <div className="pointer-events-none absolute inset-x-8 top-1/2 h-[2px] -translate-y-1/2 bg-emerald-400/80 shadow-[0_0_8px_#34d399]" />
        </div>
        <div className="text-[12px] text-v4-muted text-center">
          {tr(
            'Point camera at Bin, SKU, UPC/EAN, QR, or GS1-128 barcode — auto-captures on detection.',
            '将镜头对准库位条码、SKU/UPC 或 GS1-128 批次条码，识别成功后将自动回填。',
          )}
        </div>
      </div>
    </Modal>
  );
};

export default CameraBarcodeModal;
