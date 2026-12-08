import React from 'react';
import { Modal } from 'antd';
import { UploadOutlined, RocketOutlined, SwapOutlined } from '@ant-design/icons';

export interface QuickOrderModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onNavigate: (path: string, title: string) => void;
}

const QUICK_ENTRY_OPTIONS = [
  {
    path: '/inbound/receiving/add',
    title: '收货操作台',
    subtitle: '创建 ASN 入库预报或现场扫码收货登记',
    badge: 'INBOUND',
    icon: <UploadOutlined />,
  },
  {
    path: '/outbound/wave',
    title: '波次管理',
    subtitle: '新建出库拣货波次并分配至作业通道',
    badge: 'OUTBOUND',
    icon: <RocketOutlined />,
  },
  {
    path: '/transit/list',
    title: '中转单列表',
    subtitle: '创建跨仓调拨或集货中转单据',
    badge: 'TRANSIT',
    icon: <SwapOutlined />,
  },
] as const;

export const QuickOrderModal: React.FC<QuickOrderModalProps> = ({
  open,
  onClose,
  onNavigate,
}) => {
  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      title="新建入库 / 出库作业单"
      width={480}
      destroyOnHidden
    >
      <div className="pt-2 space-y-2.5">
        {QUICK_ENTRY_OPTIONS.map((opt) => (
          <button
            key={opt.path}
            type="button"
            onClick={() => {
              onClose();
              onNavigate(opt.path, opt.title);
            }}
            className="w-full text-left p-3.5 rounded-[6px] border border-wms-border-strong bg-wms-sunken hover:border-wms-accent hover:bg-wms-accent-tint transition-colors cursor-pointer flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-3 min-w-0">
              <span className="h-9 w-9 rounded-[4px] bg-wms-accent text-white inline-flex items-center justify-center text-[16px] shrink-0">
                {opt.icon}
              </span>
              <div className="min-w-0">
                <div className="text-[14px] font-bold text-wms-ink">
                  {opt.title}
                </div>
                <div className="text-[12px] text-wms-ink-secondary mt-0.5">
                  {opt.subtitle}
                </div>
              </div>
            </div>
            <span className="wms-mono text-[10px] font-bold px-2 py-0.5 rounded-[3px] bg-wms-surface border border-wms-border text-wms-accent shrink-0">
              {opt.badge}
            </span>
          </button>
        ))}
      </div>
    </Modal>
  );
};

export default QuickOrderModal;
