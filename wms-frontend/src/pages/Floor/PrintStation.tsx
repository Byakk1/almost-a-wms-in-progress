import React, { useEffect, useRef, useState } from 'react';
import { Button, Input, Select, Space } from 'antd';
import { CopyOutlined, DownloadOutlined, FilePdfOutlined, PrinterOutlined } from '@ant-design/icons';
import { FloorShell, playScanTone } from './FloorShell';
import { V4Card, V4StatusPill } from '../../components/v4';
import BarcodeBatchModal from '../../components/v4/BarcodeBatchModal';
import { openBase64Pdf } from '../../utils/download';
import { useI18n } from '../../i18n';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import { dispatchPrintJob, downloadZplFile, printViaSandboxedBrowser } from '../../utils/silentPrint';

interface PrinterOpt {
  id: string;
  name: string;
  printerType: string;
  paperSize: string;
  endpoint?: string | null;
  isDefault: boolean;
}

const PrintStation: React.FC = () => {
  const { tr } = useI18n();
  const [docType, setDocType] = useState<'SHIPPING_LABEL' | 'PICK_LIST' | 'PACKING_SLIP' | 'SCAN_FORM'>('SHIPPING_LABEL');
  const [format, setFormat] = useState<'HTML' | 'ZPL'>('HTML');
  const [queryCode, setQueryCode] = useState('');
  const [reason, setReason] = useState('');
  const [printers, setPrinters] = useState<PrinterOpt[]>([]);
  const [printerName, setPrinterName] = useState<string>('Default Printer');
  const [printing, setPrinting] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [barcodeModal, setBarcodeModal] = useState<{ open: boolean; targetType: 'LOCATION' | 'SKU' }>({
    open: false,
    targetType: 'LOCATION',
  });
  const [preview, setPreview] = useState<{
    format: string;
    payload: string;
    entityNo: string;
    reprintCount: number;
    transportNote?: string;
  } | null>(null);
  const inputRef = useRef<any>(null);

  const handleDemoBarcodeSheet = async () => {
    setDemoLoading(true);
    try {
      const res: any = await request.get('/printing/demo-barcode-sheet');
      const data = res?.data;
      if (data?.contentBase64) {
        openBase64Pdf(data.contentBase64, data.fileName || 'cherry-wms-demo-barcodes.pdf');
        message.success(
          tr(
            `Generated 2-page Demo Test Barcode PDF (${data.warehouseCode})`,
            `已生成 2 页可打印 Demo 测试条码表 PDF（${data.warehouseCode}）`,
          ),
        );
      }
    } catch {
      // handled by interceptor
    } finally {
      setDemoLoading(false);
    }
  };

  useEffect(() => {
    request
      .get('/printing/printers')
      .then((res: any) => {
        const list: PrinterOpt[] = Array.isArray(res?.data) ? res.data : [];
        setPrinters(list);
        const def = list.find((p) => p.isDefault) ?? list[0];
        if (def) setPrinterName(def.name);
      })
      .catch(() => undefined);
  }, []);

  const openBrowserPrint = (html: string, entityNo: string) => {
    printViaSandboxedBrowser({ format: 'HTML', payload: html, docName: entityNo });
  };

  const handlePrint = async () => {
    const code = queryCode.trim();
    if (!code || printing) return;
    setPrinting(true);
    try {
      const activePrinter = printers.find((p) => p.name === printerName);
      const res: any = await request.post('/printing/print', {
        docType,
        queryCode: code,
        format,
        printerName,
        reason: reason.trim() || undefined,
      });
      const data = res?.data;
      playScanTone('ok');
      const dispatched = await dispatchPrintJob({
        format: data.format,
        payload: data.payload,
        docName: data.entityNo,
        printerName: activePrinter?.name || printerName,
        endpoint: activePrinter?.endpoint || undefined,
      });
      setPreview({
        format: data.format,
        payload: data.payload,
        entityNo: data.entityNo,
        reprintCount: data.reprintCount,
        transportNote: dispatched.detail,
      });
      message.success(
        tr(
          `Printed ${data.entityNo} (Print #${data.reprintCount}) · ${dispatched.detail}`,
          `已生成打印单据 ${data.entityNo}（第 ${data.reprintCount} 次）· ${dispatched.detail}`,
        ),
      );
      setQueryCode('');
    } catch {
      playScanTone('err');
    } finally {
      setPrinting(false);
      inputRef.current?.focus();
    }
  };

  return (
    <FloorShell
      stationCode="S11"
      titleEn="Document Print & Reprint Station"
      titleZh="单据打印 / 补打台"
      subtitleEn="Scan order number, tracking number, or manifest no to print thermal ZPL or browser PDF with full reprint logging"
      subtitleZh="扫描出库单号、跟踪号或交接总单号快速打印；第 2 次及以上补打将强制记录重打原因与审计日志"
    >
      <V4Card>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 mb-3">
          <Select
            size="large"
            value={docType}
            onChange={(v) => setDocType(v)}
            options={[
              { value: 'SHIPPING_LABEL', label: tr('Shipping Label', '物流面单') },
              { value: 'PACKING_SLIP', label: tr('Packing Slip', '装箱单') },
              { value: 'PICK_LIST', label: tr('Pick List', '拣货单') },
              { value: 'SCAN_FORM', label: tr('Scan Form / Handover', '交接总单 / Scan Form') },
            ]}
          />
          <Select
            size="large"
            value={format}
            onChange={(v) => setFormat(v)}
            options={[
              { value: 'HTML', label: tr('Browser PDF / Print', '浏览器 PDF 打印') },
              { value: 'ZPL', label: tr('Thermal ZPL', '热敏 ZPL 指令') },
            ]}
          />
          <Select
            size="large"
            value={printerName}
            onChange={(v) => setPrinterName(v)}
            options={
              printers.length > 0
                ? printers.map((p) => ({ value: p.name, label: `${p.name} (${p.paperSize})` }))
                : [{ value: 'Default Printer', label: 'Default Printer' }]
            }
          />
          <Input
            size="large"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={tr('Reprint reason (required for 2nd+ print)', '重打原因（第2次及以上必填）')}
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Input
            ref={inputRef}
            autoFocus
            size="large"
            value={queryCode}
            onChange={(e) => setQueryCode(e.target.value)}
            onPressEnter={handlePrint}
            placeholder={tr('Scan Order No / Tracking No / Manifest No...', '扫描出库单号 / 跟踪号 / 交接单号并按回车打印…')}
            className="flex-1 min-w-[280px]"
            disabled={printing}
          />
          <Button type="primary" size="large" onClick={handlePrint} loading={printing}>
            {tr('Print Document', '立即打印')}
          </Button>
        </div>
      </V4Card>

      {preview && (
        <V4Card
          title={`${preview.entityNo} (${preview.format})`}
          subtitle={preview.transportNote}
          extra={
            <div className="flex items-center gap-2">
              <V4StatusPill label={`Print #${preview.reprintCount}`} tone={preview.reprintCount > 1 ? 'amber' : 'green'} />
              {preview.format === 'HTML' && (
                <Button size="small" onClick={() => openBrowserPrint(preview.payload, preview.entityNo)}>
                  {tr('Open Print Window', '再次弹出打印窗口')}
                </Button>
              )}
              {preview.format === 'ZPL' && (
                <>
                  <Button
                    size="small"
                    icon={<CopyOutlined />}
                    onClick={() => {
                      void navigator.clipboard?.writeText(preview.payload);
                      message.success(tr('ZPL copied', 'ZPL 已复制'));
                    }}
                  >
                    {tr('Copy ZPL', '复制 ZPL')}
                  </Button>
                  <Button
                    size="small"
                    icon={<DownloadOutlined />}
                    onClick={() => downloadZplFile(preview.payload, preview.entityNo)}
                  >
                    .zpl
                  </Button>
                </>
              )}
            </div>
          }
        >
          {preview.format === 'ZPL' ? (
            <pre className="p-4 rounded-xl bg-v4-elevated text-[12px] font-mono overflow-x-auto whitespace-pre-wrap">
              {preview.payload}
            </pre>
          ) : (
            <iframe
              title="print-preview"
              sandbox="allow-same-origin"
              srcDoc={preview.payload}
              className="w-full h-[380px] rounded-xl border border-v4-border bg-white"
            />
          )}
        </V4Card>
      )}

      <V4Card
        title={tr('Day-1 Barcode Labels & Printable Test Sheet', '开仓条码批量打印 & Demo 测试条码表')}
        subtitle={tr(
          'Print crisp ISO-15417 Code 128B vector labels (A4 grid, 4×6 thermal PDF, or Zebra ZPL) or download a 2-page scan test sheet for PDA walkthroughs.',
          '一键生成真矢量 Code 128B 条码（支持 A4 标签纸、4×6 热敏 PDF 或 Zebra ZPL 指令），或打印 2 页 Demo 测试条码表直接拿扫码枪跑通全流程。',
        )}
      >
        <Space wrap>
          <Button
            type="primary"
            icon={<FilePdfOutlined />}
            loading={demoLoading}
            onClick={() => void handleDemoBarcodeSheet()}
          >
            {tr('2-Page Demo Test Barcode Sheet (PDF)', '下载 2 页 Demo 测试条码表（PDF）')}
          </Button>
          <Button
            icon={<PrinterOutlined />}
            onClick={() => setBarcodeModal({ open: true, targetType: 'LOCATION' })}
          >
            {tr('Batch Print Bin Barcodes', '批量打印库位条码')}
          </Button>
          <Button
            icon={<PrinterOutlined />}
            onClick={() => setBarcodeModal({ open: true, targetType: 'SKU' })}
          >
            {tr('Batch Print SKU Barcodes', '批量打印 SKU 条码')}
          </Button>
        </Space>
      </V4Card>

      <BarcodeBatchModal
        open={barcodeModal.open}
        onClose={() => setBarcodeModal((prev) => ({ ...prev, open: false }))}
        targetType={barcodeModal.targetType}
      />
    </FloorShell>
  );
};

export default PrintStation;
