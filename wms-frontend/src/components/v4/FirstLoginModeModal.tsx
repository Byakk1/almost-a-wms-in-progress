import React, { useState } from 'react';
import { Checkbox, Modal, Tag } from 'antd';
import { useI18n } from '../../i18n';
import { useSystemModules } from '../../contexts/SystemModulesContext';
import { message } from '../../utils/feedback';

interface FirstLoginModeModalProps {
  open: boolean;
}

export const FirstLoginModeModal: React.FC<FirstLoginModeModalProps> = ({ open }) => {
  const { tr } = useI18n();
  const { updateModules } = useSystemModules();
  const [selected, setSelected] = useState<'3pl' | '1pl'>('3pl');
  const [keepReturnsVasIn1pl, setKeepReturnsVasIn1pl] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      if (selected === '3pl') {
        await updateModules({
          billingEnabled: true,
          fbaTransitEnabled: true,
          returnsVasEnabled: true,
          markSetupCompleted: true,
        });
        message.success(
          tr(
            'Cross-Border 3PL Full Mode activated (all modules enabled)',
            '已启用「跨境 3PL 全功能模式」（全部模块已开启）',
          ),
        );
      } else {
        await updateModules({
          billingEnabled: false,
          fbaTransitEnabled: false,
          returnsVasEnabled: keepReturnsVasIn1pl,
          markSetupCompleted: true,
        });
        message.success(
          tr(
            'Self-Operated 1PL Mode activated — default internal owner auto-bound and billing holds disabled',
            '已启用「自营单仓 1PL 极简模式」：已自动创建并绑定默认内部货主，同时关闭预付费核价冻结',
          ),
        );
      }
    } catch {
      // Request interceptor surfaces detailed blocker / error message
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      closable={false}
      maskClosable={false}
      width={680}
      title={tr('Choose Your Warehouse Operating Mode', '选择仓库业务模式（可随时切换）')}
      okText={tr('Confirm & Start', '确认并进入系统')}
      onOk={() => void handleConfirm()}
      confirmLoading={submitting}
      cancelButtonProps={{ style: { display: 'none' } }}
      destroyOnHidden
    >
      <div className="space-y-4 pt-1">
        <p className="text-[13px] text-v4-muted m-0">
          {tr(
            'Pick the workflow preset that matches your operation today. All modules can be toggled later in Settings → Feature Modules with zero data loss.',
            '按当前仓库业务形态选择开箱预设。后续随时可在「系统设置 → 功能模块」中独立启停，历史数据永久保留。',
          )}
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => setSelected('3pl')}
            className={`text-left rounded-xl border p-4 transition-all cursor-pointer bg-v4-surface ${
              selected === '3pl'
                ? 'border-v4-primary ring-2 ring-v4-primary/20'
                : 'border-v4-border hover:border-v4-primary/50'
            }`}
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-[14px] font-bold text-v4-heading">
                {tr('Cross-Border 3PL (Full)', '跨境 3PL / 多货主海外仓')}
              </span>
              <Tag color="blue">{tr('Recommended', '默认推荐')}</Tag>
            </div>
            <p className="text-[12.5px] text-v4-muted leading-relaxed m-0">
              {tr(
                'Full multi-client 3PL stack: dual SELL/COST rate cards, prepaid wallet holds, monthly billing, carrier bill reconciliation, FBA / Transit & Returns / VAS.',
                '完整多货主海外仓全功能：双价卡计费、预付费冻结闸门、月结账单、尾程对账追缴、FBA/中转揽收、退货质检与 VAS 增值工单。',
              )}
            </p>
          </button>

          <button
            type="button"
            onClick={() => setSelected('1pl')}
            className={`text-left rounded-xl border p-4 transition-all cursor-pointer bg-v4-surface ${
              selected === '1pl'
                ? 'border-v4-primary ring-2 ring-v4-primary/20'
                : 'border-v4-border hover:border-v4-primary/50'
            }`}
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-[14px] font-bold text-v4-heading">
                {tr('Self-Operated 1PL (Minimal)', '自营单仓 1PL（极简版）')}
              </span>
              <Tag color="green">{tr('Zero Billing Setup', '免配价卡')}</Tag>
            </div>
            <p className="text-[12.5px] text-v4-muted leading-relaxed m-0">
              {tr(
                'Clean single-warehouse fulfillment (SKU, Bins, Receiving, Putaway, Pick, Pack, Ship, Stock Count, PDA). Auto-creates default internal owner and bypasses rate-card holds.',
                '聚焦单仓收发存核心（商品、库位、入库、上架、拣货、打包、发货、盘点、PDA）。自动建默认内部货主，免配价卡与月结账单。',
              )}
            </p>
          </button>
        </div>

        {selected === '1pl' && (
          <div className="rounded-lg border border-v4-border bg-v4-elevated px-3.5 py-2.5">
            <Checkbox
              checked={keepReturnsVasIn1pl}
              onChange={(e) => setKeepReturnsVasIn1pl(e.target.checked)}
            >
              <span className="text-[12.5px] text-v4-ink">
                {tr(
                  'Keep Returns (RMA) & VAS Work Orders enabled',
                  '同时保留「退货质检（RMA）与库内增值工单（VAS）」模块',
                )}
              </span>
            </Checkbox>
          </div>
        )}
      </div>
    </Modal>
  );
};

export default FirstLoginModeModal;
