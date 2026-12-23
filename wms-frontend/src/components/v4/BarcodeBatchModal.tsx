import React, { useState } from 'react';
import { Button, InputNumber, Modal, Radio, Space } from 'antd';
import { PrinterOutlined } from '@ant-design/icons';
import request from '../../utils/request';
import { downloadBase64File, openBase64Pdf } from '../../utils/download';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';

export interface BarcodeBatchModalProps {
  open: boolean;
  onClose: () => void;
  targetType: 'LOCATION' | 'SKU';
  warehouseId?: string;
  ids?: string[];
  scopeLabel?: string;
}

export const BarcodeBatchModal: React.FC<BarcodeBatchModalProps> = ({
  open,
  onClose,
  targetType,
  warehouseId,
  ids,
  scopeLabel,
}) => {
  const { tr } = useI18n();
  const [format, setFormat] = useState<'PDF_A4_GRID' | 'PDF_4X6' | 'ZPL'>('PDF_A4_GRID');
  const [copies, setCopies] = useState<number>(1);
  const [loading, setLoading] = useState(false);

  const handleGenerate = async (downloadOnly = false) => {
    setLoading(true);
    try {
      const res: any = await request.post('/printing/barcodes/batch', {
        targetType,
        format,
        warehouseId: warehouseId || undefined,
        ids: ids && ids.length > 0 ? ids : undefined,
        copies,
      });
      const data = res?.data;
      if (!data?.contentBase64) return;

      if (data.format === 'ZPL' || downloadOnly) {
        downloadBase64File(data.contentBase64, data.fileName, data.mimeType);
      } else {
        openBase64Pdf(data.contentBase64, data.fileName);
      }

      message.success(
        tr(
          `Generated ${data.labelCount} Code128B label(s) (${data.format})`,
          `已生成 ${data.labelCount} 张 Code128B 矢量条码（${data.format}）`,
        ),
      );
      onClose();
    } catch {
      // handled by request interceptor
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={500}
      destroyOnHidden
      title={
        targetType === 'LOCATION'
          ? tr('Print Bin Location Barcodes (Code 128B)', '批量打印库位条码（Code 128B 矢量）')
          : tr('Print SKU Barcodes (Code 128B)', '批量打印商品 SKU 条码（Code 128B 矢量）')
      }
      footer={
        <Space>
          <Button onClick={onClose}>{tr('Cancel', '取消')}</Button>
          {format !== 'ZPL' && (
            <Button loading={loading} onClick={() => void handleGenerate(true)}>
              {tr('Download PDF', '下载 PDF')}
            </Button>
          )}
          <Button
            type="primary"
            icon={<PrinterOutlined />}
            loading={loading}
            onClick={() => void handleGenerate(false)}
          >
            {format === 'ZPL'
              ? tr('Download ZPL File', '下载热敏 ZPL 文件')
              : tr('Open PDF Preview', '生成并预览 PDF')}
          </Button>
        </Space>
      }
    >
      <div className="space-y-4 pt-2">
        {scopeLabel && (
          <div className="rounded-lg border border-v4-border bg-v4-elevated px-3 py-2 text-[12.5px] text-v4-ink">
            {scopeLabel}
          </div>
        )}

        <div>
          <div className="text-[12.5px] font-semibold text-v4-heading mb-2">
            {tr('Output Format', '输出纸张 / 指令格式')}
          </div>
          <Radio.Group
            value={format}
            onChange={(e) => setFormat(e.target.value)}
            className="flex flex-col gap-2"
          >
            <Radio value="PDF_A4_GRID">
              {tr('A4 Label Sheet PDF (3×7 grid, 21 labels/page)', 'A4 网格标签纸 PDF（3×7 排版，每页 21 张，普通激光打印机可用）')}
            </Radio>
            <Radio value="PDF_4X6">
              {tr('4×6 Thermal PDF (1 large vector label/page)', '4×6 英寸热敏 PDF（每页 1 张大号矢量条码）')}
            </Radio>
            <Radio value="ZPL">
              {tr('Zebra ZPL II Thermal File (.zpl)', 'Zebra ZPL II 热敏指令文件（.zpl）')}
            </Radio>
          </Radio.Group>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-[12.5px] font-semibold text-v4-heading">
            {tr('Copies per Item', '每项打印份数')}
          </span>
          <InputNumber
            min={1}
            max={50}
            value={copies}
            onChange={(v) => setCopies(Number(v) || 1)}
          />
        </div>
      </div>
    </Modal>
  );
};

export default BarcodeBatchModal;
