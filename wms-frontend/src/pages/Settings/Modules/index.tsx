import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Select, Space, Switch, Tag } from 'antd';
import { V4Card, V4PageHeader, V4StatusPill } from '../../../components/v4';
import { useI18n } from '../../../i18n';
import { useSystemModules } from '../../../contexts/SystemModulesContext';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';

interface BlockerItem {
  module: string;
  entity: string;
  label: string;
  count: number;
}

const SystemModulesPage: React.FC = () => {
  const { tr } = useI18n();
  const {
    billingEnabled,
    fbaTransitEnabled,
    returnsVasEnabled,
    defaultCustomerId,
    defaultCustomerCode,
    defaultCustomerName,
    updatedAt,
    updateModules,
  } = useSystemModules();

  const [draftBilling, setDraftBilling] = useState(billingEnabled);
  const [draftFbaTransit, setDraftFbaTransit] = useState(fbaTransitEnabled);
  const [draftReturnsVas, setDraftReturnsVas] = useState(returnsVasEnabled);
  const [draftDefaultCustomerId, setDraftDefaultCustomerId] = useState<string | null>(defaultCustomerId);
  const [customers, setCustomers] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [saving, setSaving] = useState(false);
  const [blockerError, setBlockerError] = useState<{ message: string; blockers: BlockerItem[] } | null>(null);

  useEffect(() => {
    setDraftBilling(billingEnabled);
    setDraftFbaTransit(fbaTransitEnabled);
    setDraftReturnsVas(returnsVasEnabled);
    setDraftDefaultCustomerId(defaultCustomerId);
  }, [billingEnabled, fbaTransitEnabled, returnsVasEnabled, defaultCustomerId]);

  const loadCustomerOptions = useCallback(() => {
    request
      .get('/products/customer-options')
      .then((res: any) => {
        const rows = Array.isArray(res?.data) ? res.data : [];
        setCustomers(
          rows.map((c: any) => ({
            id: c.id,
            code: c.customerCode ?? c.code ?? '',
            name: c.name ?? '',
          })),
        );
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    loadCustomerOptions();
  }, [loadCustomerOptions]);

  const handleSave = async (override?: {
    billingEnabled: boolean;
    fbaTransitEnabled: boolean;
    returnsVasEnabled: boolean;
  }) => {
    setSaving(true);
    setBlockerError(null);
    try {
      const next = override ?? {
        billingEnabled: draftBilling,
        fbaTransitEnabled: draftFbaTransit,
        returnsVasEnabled: draftReturnsVas,
      };
      await updateModules({
        ...next,
        defaultCustomerId: !next.billingEnabled ? draftDefaultCustomerId : undefined,
        markSetupCompleted: true,
      });
      loadCustomerOptions();
      message.success(tr('System module settings saved', '系统功能模块开关已更新并全局生效'));
    } catch (err: any) {
      const respData = err?.response?.data;
      const blockers = Array.isArray(respData?.blockers) ? respData.blockers : [];
      const errMsg =
        respData?.message || err?.message || tr('Failed to update module settings', '更新模块开关失败');
      if (blockers.length > 0 || err?.response?.status === 409) {
        setBlockerError({ message: String(errMsg), blockers });
      }
    } finally {
      setSaving(false);
    }
  };

  const isDirty =
    draftBilling !== billingEnabled ||
    draftFbaTransit !== fbaTransitEnabled ||
    draftReturnsVas !== returnsVasEnabled ||
    (!draftBilling && draftDefaultCustomerId !== defaultCustomerId);

  const modules = [
    {
      key: 'billing',
      title: tr('3PL Billing, Rate Cards & Multi-Shipper Portal', '3PL 计费、价卡与货主门户'),
      desc: tr(
        'Controls dual SELL/COST rate cards, prepaid wallet holds on order allocation, monthly bill generation, carrier reconciliation, daily rent snapshot alerts, Customer management & Customer Portal. Turning OFF auto-binds a default internal owner and bypasses pricing holds.',
        '控制双价卡体系、出库预付费核价/余额冻结、月结账单、尾程对账、仓租日快照巡检告警、客户管理及货主门户。关闭后自动绑定默认内部货主（SELF），建单免选货主且分配库存跳过核价冻结。',
      ),
      enabled: draftBilling,
      onChange: setDraftBilling,
    },
    {
      key: 'fbaTransit',
      title: tr('FBA Dedicated Line, LPN Pallets & Transit / Pickups', 'FBA 专线、LPN 托盘与中转揽收'),
      desc: tr(
        'Controls FBA Orders, LPN Pallets/Cartons, FBA Transfers, Transit Orders, Pickup Orders, Box Measurement, and FBA floor stations (S12–S15).',
        '控制 FBA 订单与贴标装箱、LPN 托盘/中转箱、FBA 跨仓转运、集运中转单、上门揽收及 S12–S15 FBA 工位。',
      ),
      enabled: draftFbaTransit,
      onChange: setDraftFbaTransit,
    },
    {
      key: 'returnsVas',
      title: tr('Returns (RMA), Unclaimed Parcels & VAS Work Orders', '退货质检（RMA）、无主包裹与 VAS 增值工单'),
      desc: tr(
        'Controls RMA return receiving/inspection, unclaimed parcel intake pool (S4), and warehouse VAS kitting/relabeling work orders.',
        '控制退货预报收货质检、无主包裹认领池（S4）以及库内换标/组装/贴标等 VAS 增值工单。',
      ),
      enabled: draftReturnsVas,
      onChange: setDraftReturnsVas,
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Feature Modules & Operating Mode', '功能模块开关与仓库模式')}
        subtitle={tr(
          'Toggle optional 3PL, FBA/Transit, and Returns/VAS modules globally. Disabling a module preserves historical read access while stopping new entries.',
          '全局控制 3 大扩展业务模块的启停。关闭模块前自动检查未完结单据；关闭后历史记录仍可只读查阅，仅暂停入口与新建。',
        )}
        badge={
          <V4StatusPill
            label={
              billingEnabled
                ? tr('3PL Multi-Client Mode', '3PL 多货主模式')
                : tr('1PL Self-Operated Mode', '1PL 自营单仓模式')
            }
            tone={billingEnabled ? 'primary' : 'green'}
          />
        }
        extra={
          <Space>
            <Button
              disabled={saving}
              onClick={() =>
                void handleSave({ billingEnabled: false, fbaTransitEnabled: false, returnsVasEnabled: false })
              }
            >
              {tr('Quick Preset: 1PL Minimal', '一键切自营 1PL 极简版')}
            </Button>
            <Button
              disabled={saving}
              onClick={() =>
                void handleSave({ billingEnabled: true, fbaTransitEnabled: true, returnsVasEnabled: true })
              }
            >
              {tr('Quick Preset: 3PL Full', '一键切 3PL 全功能版')}
            </Button>
          </Space>
        }
      />

      {blockerError && (
        <Alert
          type="error"
          showIcon
          closable
          onClose={() => setBlockerError(null)}
          message={tr('Cannot disable module while in-flight documents exist', '存在未完结单据，已拦截关闭操作')}
          description={
            <div className="space-y-1">
              <div>{blockerError.message}</div>
              {blockerError.blockers.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {blockerError.blockers.map((b) => (
                    <Tag key={`${b.module}-${b.entity}`} color="red">
                      {b.label}: {b.count}
                    </Tag>
                  ))}
                </div>
              )}
            </div>
          }
        />
      )}

      <V4Card
        title={tr('Module Switches (Global System Config)', '核心业务模块开关（全系统统一生效）')}
        subtitle={
          updatedAt
            ? tr(
                `Last updated: ${String(updatedAt).replace('T', ' ').slice(0, 19)} UTC`,
                `最近更新：${String(updatedAt).replace('T', ' ').slice(0, 19)} UTC`,
              )
            : tr('Using default full 3PL configuration', '当前使用默认全功能配置')
        }
      >
        <div className="space-y-4">
          {modules.map((m) => (
            <div
              key={m.key}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-v4-border bg-v4-elevated px-4 py-3.5"
            >
              <div className="space-y-1 max-w-3xl">
                <div className="flex items-center gap-2">
                  <span className="text-[14px] font-bold text-v4-heading">{m.title}</span>
                  <Tag color={m.enabled ? 'green' : 'default'}>
                    {m.enabled ? tr('ENABLED', '已开启') : tr('DISABLED', '已关闭')}
                  </Tag>
                </div>
                <p className="text-[12.5px] text-v4-muted m-0">{m.desc}</p>
              </div>
              <Switch checked={m.enabled} onChange={m.onChange} />
            </div>
          ))}

          {!draftBilling && (
            <div className="rounded-xl border border-v4-border bg-v4-surface p-4 space-y-2">
              <div className="text-[13px] font-bold text-v4-heading">
                {tr('Default Internal Owner (1PL Mode)', '自营单仓默认内部货主（1PL 模式）')}
              </div>
              <p className="text-[12px] text-v4-muted m-0">
                {tr(
                  'When 3PL Billing is OFF, new products, receiving orders, and outbound orders automatically bind to this owner. Leave blank to auto-create/use SELF.',
                  '关闭 3PL 计费后，新建商品、入库单与出库单将自动归属该内部货主；留空保存时系统会自动创建并绑定 SELF（自营默认货主）。',
                )}
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Select
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  style={{ width: 320 }}
                  value={draftDefaultCustomerId ?? undefined}
                  onChange={(v) => setDraftDefaultCustomerId(v ?? null)}
                  placeholder={tr('Auto-provision SELF internal owner', '自动创建/绑定 SELF 自营默认货主')}
                  options={customers.map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }))}
                />
                {defaultCustomerCode && (
                  <Tag color="blue" className="v4-mono">
                    {tr('Active', '当前绑定')}: {defaultCustomerCode} · {defaultCustomerName}
                  </Tag>
                )}
              </div>
            </div>
          )}

          <div className="flex justify-end pt-2">
            <Button
              type="primary"
              loading={saving}
              disabled={!isDirty}
              onClick={() => void handleSave()}
            >
              {tr('Save Module Configuration', '保存模块开关配置')}
            </Button>
          </div>
        </div>
      </V4Card>
    </div>
  );
};

export default SystemModulesPage;
