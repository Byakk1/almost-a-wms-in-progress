import React from 'react';
import { Modal } from 'antd';
import {
  IconInbound,
  IconOutbound,
  IconPda,
  IconWarehouse,
} from '../v4/V4Icons';
import { useI18n } from '../../i18n';

export interface QuickOrderModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onNavigate: (path: string, title: string) => void;
}

export const QuickOrderModal: React.FC<QuickOrderModalProps> = ({
  open,
  onClose,
  onNavigate,
}) => {
  const { tr } = useI18n();

  const shortcuts = [
    {
      key: 'receiving',
      path: '/inbound/receiving',
      title: tr('Create Receiving Order', '新建入库收货单'),
      desc: tr('Schedule ASN inbound arrival & dock receipt', '登记入库预约单并执行收货核验'),
      icon: <IconInbound size={22} />,
    },
    {
      key: 'outbound',
      path: '/outbound/picking',
      title: tr('Create Outbound Order', '新建出库发货单'),
      desc: tr('Create or bulk-import customer fulfillment orders', '手工新建或批量导入出库订单'),
      icon: <IconOutbound size={22} />,
    },
    {
      key: 'wave',
      path: '/outbound/wave',
      title: tr('Release Picking Wave', '生成拣货波次'),
      desc: tr('Batch orders into optimized warehouse waves', '按承运商与库区汇总生成波次'),
      icon: <IconWarehouse size={22} />,
    },
    {
      key: 'pda',
      path: '/pda',
      title: tr('Launch PDA Scanner', '打开 PDA 扫码作业台'),
      desc: tr('Handheld barcode scan for pick, putaway & replenish', '进入手持终端库位条码扫码界面'),
      icon: <IconPda size={22} />,
    },
  ];

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={540}
      title={tr('Quick Warehouse Actions', '快捷仓储作业入口')}
      destroyOnHidden
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
        {shortcuts.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => {
              onClose();
              onNavigate(item.path, item.title);
            }}
            className="flex items-start gap-3.5 rounded-[18px] border border-v4-border bg-v4-elevated p-4 text-left transition-all hover:-translate-y-0.5 hover:border-v4-primary cursor-pointer"
          >
            <span
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full"
              style={{
                backgroundColor: 'var(--primary-tint)',
                color: 'var(--primary)',
              }}
            >
              {item.icon}
            </span>
            <div className="min-w-0">
              <div className="text-[13.5px] font-bold text-v4-heading">
                {item.title}
              </div>
              <div className="mt-1 text-[11.5px] leading-snug text-v4-muted">
                {item.desc}
              </div>
            </div>
          </button>
        ))}
      </div>
    </Modal>
  );
};

export default QuickOrderModal;
