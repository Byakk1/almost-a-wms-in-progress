import React, { useMemo, useState } from 'react';
import { Modal } from 'antd';
import { IconSearch } from './V4Icons';
import { useI18n } from '../../i18n';
import { canAccessPath, useRole } from '../../router/permissions';
import { menuRoutes, type RouteModuleKey } from '../../router/routes';
import { useSystemModules } from '../../contexts/SystemModulesContext';

const PATH_MODULE_MAP = (() => {
  const map = new Map<string, RouteModuleKey>();
  const walk = (routes: typeof menuRoutes, inherited?: RouteModuleKey) => {
    for (const r of routes) {
      const mod = r.moduleKey ?? inherited;
      if (mod && r.path) map.set(r.path, mod);
      if (r.routes) walk(r.routes, mod);
    }
  };
  walk(menuRoutes);
  return map;
})();

export interface CommandEntry {
  path: string;
  titleZh: string;
  titleEn: string;
  category: string;
  aliases: string[];
  action?: 'OPEN_EXPORTS';
}

export const COMMAND_ENTRIES: CommandEntry[] = [
  { path: '/floor', titleZh: '一线工位大厅', titleEn: 'Floor Station Hub', category: '工位大厅', aliases: ['作业大厅', '工位', '扫码大厅', 'floor'] },
  { path: '/dashboard', titleZh: '运营看板', titleEn: 'Overview Dashboard', category: '工作台', aliases: ['看板', '仪表盘', '首页'] },
  { path: '/dock-calendar', titleZh: '码头预约日历', titleEn: 'Dock Calendar', category: '工作台', aliases: ['月台预约', '码头排期'] },
  { path: '/messages', titleZh: '团队调度消息', titleEn: 'Team Messages', category: '工作台', aliases: ['消息', '团队聊天', '调度'] },
  { path: '/customer/list', titleZh: '客户管理', titleEn: 'Customers', category: '客户与订单', aliases: ['客户列表', '我的客户', '客户查询'] },
  { path: '/customer/account-flow', titleZh: '客户账户流水', titleEn: 'Account Ledger', category: '财务与计费', aliases: ['账户流水', '余额明细'] },
  { path: '/product/manage', titleZh: '产品目录', titleEn: 'SKU Directory', category: '客户与订单', aliases: ['产品管理', '产品仓库属性', 'SKU'] },
  { path: '/outbound/picking', titleZh: '订单中心', titleEn: 'Order Center', category: '客户与订单', aliases: ['订单查询', '导出订单', '导出订单模版映射', '更改签出重', '批量更改签出重', '标签上传', '同步服务商问题件'] },
  { path: '/orders/intercepts', titleZh: '拦截管理', titleEn: 'Order Intercepts', category: '客户与订单', aliases: ['拦截管理', '物流拦截', '订单拦截'] },
  { path: '/floor/intercept-hold', titleZh: '拦截找货工位 (S10)', titleEn: 'Intercept Hold Station', category: '工位大厅', aliases: ['完成拦截', '找货拦截'] },
  { path: '/orders/print-logs', titleZh: '单据与重打日志', titleEn: 'Print Logs & Printers', category: '客户与订单', aliases: ['重打单据日志', '打印机设置', '单据同步管理', '重打管理'] },
  { path: '/floor/print', titleZh: '单据打印/补打台 (S11)', titleEn: 'Print Station', category: '工位大厅', aliases: ['打印单据', '补打面单'] },
  { path: '/outbound/exception', titleZh: '出库问题件', titleEn: 'Outbound Issues', category: '客户与订单', aliases: ['问题件列表', '问题件处理', '异常处理'] },
  { path: '/exception/center', titleZh: '统一异常中心', titleEn: 'Exception Center', category: '客户与订单', aliases: ['问题列表', '异常中心'] },
  { path: '/document/return', titleZh: '退件与无主认领', titleEn: 'Returns & Unclaimed Claims', category: '客户与订单', aliases: ['退仓管理', '退件管理', '待处理退件', '认领管理', '无主件'] },
  { path: '/floor/unclaimed', titleZh: '无主件/退件收货台 (S4)', titleEn: 'Unclaimed & Return Station', category: '工位大厅', aliases: ['无主包裹登记', '认领收货'] },
  { path: '/inbound/receiving', titleZh: '收货单管理', titleEn: 'Receiving Orders', category: '入库与库内', aliases: ['收货管理', '入库单'] },
  { path: '/inbound/receiving/add', titleZh: '扫码收货台 (S1/S2)', titleEn: 'Receiving Bench', category: '工位大厅', aliases: ['收货', '到仓扫描', '序列号收货'] },
  { path: '/inbound/putaway', titleZh: '上架管理 (S3)', titleEn: 'Putaway Orders', category: '入库与库内', aliases: ['上架', '上架管理'] },
  { path: '/inbound/putaway/diff', titleZh: '上架差异', titleEn: 'Putaway Variances', category: '入库与库内', aliases: ['上架差异'] },
  { path: '/outbound/wave', titleZh: '波次与平台批次', titleEn: 'Waves & Platform Batches', category: '出库与中转', aliases: ['订单下架', '拣货单列表', '平台发货批次', '波次管理'] },
  { path: '/outbound/pick-workbench', titleZh: '拣货作业台 (S5)', titleEn: 'Pick Workbench', category: '工位大厅', aliases: ['拣货管理', '扫码拣货'] },
  { path: '/outbound/packing', titleZh: '按单打包/装箱台 (S6)', titleEn: 'Order Packing Bench', category: '工位大厅', aliases: ['按单打包', '订单装箱', '打包管理'] },
  { path: '/floor/pack-sku', titleZh: '按 SKU 打包台 (S7)', titleEn: 'Pack by SKU Station', category: '工位大厅', aliases: ['按SKU打包', '爆品打包'] },
  { path: '/floor/sort-wall', titleZh: '二次分拣播种墙 (S8)', titleEn: 'Secondary Sort Wall', category: '工位大厅', aliases: ['二次分拣', '播种墙'] },
  { path: '/outbound/signout', titleZh: '出货签出台 (S9)', titleEn: 'Order Sign-out', category: '工位大厅', aliases: ['订单签出', '导入签出', '出货管理'] },
  { path: '/outbound/shipment/main', titleZh: '出货总单与交接单', titleEn: 'Carrier Manifests & Scan Form', category: '出库与中转', aliases: ['出货总单管理', '打印Scan Form', '交接单'] },
  { path: '/transit/list', titleZh: '中转单管理', titleEn: 'Transit Orders', category: '出库与中转', aliases: ['中转收货管理', '中转收货', '出货单管理'] },
  { path: '/transit/box-measure', titleZh: '箱子测量台 (S16)', titleEn: 'Box Measurement', category: '工位大厅', aliases: ['箱子列表', '箱子测量', '待测量列表'] },
  { path: '/transit/signout', titleZh: '中转签出台 (S17)', titleEn: 'Transit Sign-out', category: '工位大厅', aliases: ['按单签出', '中转签出'] },
  { path: '/fba/orders', titleZh: 'FBA 订单管理', titleEn: 'FBA Orders & Picking', category: 'FBA 专线', aliases: ['FBA订单列表', 'FBA拣货列表', 'FBA订单日志', '手工收费'] },
  { path: '/fba/transfers', titleZh: 'FBA 转运与异常', titleEn: 'FBA Transfers & Exceptions', category: 'FBA 专线', aliases: ['FBA转运列表', '转运异常列表'] },
  { path: '/fba/channels', titleZh: 'FBA 地址与产品', titleEn: 'Amazon FC & FBA Channels', category: 'FBA 专线', aliases: ['FBA地址列表', 'FBA物流产品', 'FC仓'] },
  { path: '/fba/fees', titleZh: 'FBA 费用与手工收费', titleEn: 'FBA Fee Rules & Charges', category: 'FBA 专线', aliases: ['FBA费用设置', '手工收费'] },
  { path: '/floor/fba-pack', titleZh: 'FBA 装箱与重测 (S12)', titleEn: 'FBA Pack & Remeasure', category: '工位大厅', aliases: ['FBA订单装箱', 'FBA装箱重测'] },
  { path: '/floor/fba-label', titleZh: 'FBA 贴标核验 (S13)', titleEn: 'FBA Label Verification', category: '工位大厅', aliases: ['FBA订单贴标', 'FBA转运贴标'] },
  { path: '/floor/fba-first-mile', titleZh: 'FBA 头程作业 (S14)', titleEn: 'FBA First-Mile Station', category: '工位大厅', aliases: ['FBA头程收货', 'FBA转运装箱', 'FBA头程签出'] },
  { path: '/floor/fba-last-mile', titleZh: 'FBA 尾程作业 (S15)', titleEn: 'FBA Last-Mile Station', category: '工位大厅', aliases: ['FBA尾程收货', 'FBA尾程签出', 'FBA订单签出'] },
  { path: '/warehouse/inventory', titleZh: '库存台账', titleEn: 'Inventory Stock', category: '入库与库内', aliases: ['库存查询', '批次库存', '产品体积查询'] },
  { path: '/warehouse/inventory/transactions', titleZh: '库存与批次流水', titleEn: 'Stock Ledger', category: '入库与库内', aliases: ['批次日志', '库存流水'] },
  { path: '/warehouse/inventory/check', titleZh: '盘点管理', titleEn: 'Inventory Count', category: '入库与库内', aliases: ['盘点单列表', '盘点'] },
  { path: '/warehouse/replenishment', titleZh: '动态补货', titleEn: 'Replenishment', category: '入库与库内', aliases: ['补货'] },
  { path: '/inventory/supplies', titleZh: '包材与拣货车', titleEn: 'Packaging & Pick Carts', category: '入库与库内', aliases: ['包材管理', '包材消耗列表', '拣货车列表', '物品管理'] },
  { path: '/inventory/reports', titleZh: '仓库经营报表', titleEn: 'Warehouse Reports', category: '入库与库内', aliases: ['仓库日报表', '日发货量统计', '日发货费用统计', '入库明细', 'sku动销率', '仓库报表'] },
  { path: '/transit/pickups', titleZh: '揽收管理', titleEn: 'Pickup Management', category: '出库与中转', aliases: ['揽收列表', '上门提货'] },
  { path: '/warehouse/location', titleZh: '仓库与库位设置', titleEn: 'Warehouses & Bins', category: '系统设置', aliases: ['仓库设置', '库位管理', '分区管理', '库位类型', '揽收地址设置'] },
  { path: '/logistics/carriers', titleZh: '服务商与物流产品', titleEn: 'Carriers & Products', category: '物流配置', aliases: ['服务商管理', '物流产品管理', '回邮地址设置', '标签模板'] },
  { path: '/logistics/rules', titleZh: '路由规则与地址校验', titleEn: 'Routing Rules & Address Check', category: '物流配置', aliases: ['特殊规则管理', '地址校验设置', '分渠道规则'] },
  { path: '/logistics/geo', titleZh: 'ODA 与州城简码', titleEn: 'ODA & Region Aliases', category: '物流配置', aliases: ['ODA设置', '偏远地区', '洲城市简码映射'] },
  { path: '/settings/master-data', titleZh: '多国主数据（国家/货币/银行卡）', titleEn: 'Countries, Currencies & Banks', category: '系统设置', aliases: ['国家管理', '货币管理', '银行卡管理', '汇率', 'SWIFT'] },
  { path: '/settings/rate-cards', titleZh: '价卡与定价审核', titleEn: 'Rate Cards & Approval', category: '财务与计费', aliases: ['物流价格确认', '物流价格审核', '物流价格列表', '客户价格', '操作费', '仓租规则'] },
  { path: '/finance/templates', titleZh: '分区与重量段模板', titleEn: 'Zone & Weight Templates', category: '财务与计费', aliases: ['分区方案设置', '重量段模板设置', '物流费用模板', '仓储价格模板'] },
  { path: '/settings/surcharges', titleZh: '附加费与独立燃油表', titleEn: 'Surcharges & Fuel', category: '财务与计费', aliases: ['物流杂费价格', '物流特殊费用', '燃油费率'] },
  { path: '/settings/tax-rates', titleZh: '税率管理', titleEn: 'Tax Rates', category: '财务与计费', aliases: ['税率'] },
  { path: '/finance/customer-pricing', titleZh: '客户套餐与单票报价', titleEn: 'Packages & Quotes', category: '财务与计费', aliases: ['客户套餐', '价格套餐设置', '客户费用折扣设置', '单票报价'] },
  { path: '/fee/calculator', titleZh: '费用试算', titleEn: 'Freight Calculator', category: '财务与计费', aliases: ['费用试算'] },
  { path: '/fee/billing', titleZh: '应收账单、未出账与模板', titleEn: 'Billing & Unbilled', category: '财务与计费', aliases: ['客户帐单管理', '应收账单', '未出账', '账单模板', '应收结算NEW'] },
  { path: '/fee/billing/generate', titleZh: '月度出账与仓租快照', titleEn: 'Generate Bills', category: '财务与计费', aliases: ['月度出账'] },
  { path: '/finance/receipts', titleZh: '收款核销与余额兑换', titleEn: 'Receipts & FX Exchange', category: '财务与计费', aliases: ['收款通知', '收款管理', '客户入账', '余额兑换记录'] },
  { path: '/finance/ledger-credit', titleZh: '手工应收、仓租与额度审核', titleEn: 'Manual Charges & Credit', category: '财务与计费', aliases: ['手工应收管理', '仓租查询', '费用查询', '额度审核', '额度申请'] },
  { path: '/announcements', titleZh: '公告栏与系统通知', titleEn: 'Announcements & Notices', category: '工作台', aliases: ['公告栏管理', '系统通知', '公告'] },
  { path: '/settings/departments', titleZh: '部门管理', titleEn: 'Departments', category: '系统设置', aliases: ['部门管理', '组织架构'] },
  { path: '/settings/branding', titleZh: 'Logo 与品牌白标设置', titleEn: 'Whitelabel & Logo', category: '系统设置', aliases: ['Logo设置', '白标配置'] },
  { path: '/settings/modules', titleZh: '功能模块开关', titleEn: 'Feature Modules', category: '系统设置', aliases: ['模块开关', '1PL模式', '精简版', '功能开关'] },
  { path: '/settings/users', titleZh: '用户中心', titleEn: 'User Management', category: '系统设置', aliases: ['用户中心', '权限管理'] },
  { path: '/settings/dictionary', titleZh: '主数据字典', titleEn: 'Data Dictionary', category: '系统设置', aliases: ['基础数据', '品类管理', '费用类型', '国家管理', '货币管理'] },
  { path: '/settings/api-keys', titleZh: 'API 密钥', titleEn: 'API Keys', category: '系统设置', aliases: ['API服务'] },
  { path: '/settings/integrations', titleZh: '消息队列与 WCS', titleEn: 'Integrations & Queue', category: '系统设置', aliases: ['WMS消息队列', 'WMS消息日志', 'Webhook', 'WCS'] },
  { path: '/settings/audit-log', titleZh: '防篡改操作日志', titleEn: 'Audit Logs', category: '系统设置', aliases: ['操作日志', '审计'] },
  { path: '#exports', titleZh: '异步导出下载中心', titleEn: 'Async Export Center', category: '全局工具', aliases: ['异步导出下载', '导出下载', 'CSV'], action: 'OPEN_EXPORTS' },
];

export interface GlobalCommandSearchProps {
  open: boolean;
  onClose: () => void;
  onSelectPath: (path: string, title?: string) => void;
  onOpenExports: () => void;
}

export const GlobalCommandSearch: React.FC<GlobalCommandSearchProps> = ({
  open,
  onClose,
  onSelectPath,
  onOpenExports,
}) => {
  const { tr, locale } = useI18n();
  const role = useRole();
  const { isModuleEnabled } = useSystemModules();
  const [query, setQuery] = useState('');

  const handleClose = () => {
    setQuery('');
    onClose();
  };

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    return COMMAND_ENTRIES.filter((entry) => {
      if (entry.path.startsWith('/')) {
        if (!canAccessPath(entry.path, role)) return false;
        const mod = PATH_MODULE_MAP.get(entry.path);
        if (mod && !isModuleEnabled(mod)) return false;
      }
      if (!q) return true;
      return (
        entry.titleZh.toLowerCase().includes(q) ||
        entry.titleEn.toLowerCase().includes(q) ||
        entry.category.toLowerCase().includes(q) ||
        entry.path.toLowerCase().includes(q) ||
        entry.aliases.some((a) => a.toLowerCase().includes(q))
      );
    }).slice(0, 18);
  }, [query, role, isModuleEnabled]);

  return (
    <Modal
      open={open}
      onCancel={handleClose}
      afterClose={() => setQuery('')}
      footer={null}
      width={620}
      destroyOnHidden
      title={tr('Quick Jump & Legacy Menu Search (Ctrl+K)', '全局直达搜索（支持旧菜单别名 · Ctrl+K）')}
    >
      <div className="space-y-3">
        <div className="relative">
          <IconSearch className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-v4-muted" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr(
              'Search screen, station, or legacy menu name (e.g. Scan Form, 拦截管理, 按SKU打包)...',
              '输入页面名、工位名或老系统菜单别名（如：按SKU打包、二次分拣、批量更改签出重、Scan Form）…',
            )}
            className="v4-input w-full pl-10"
          />
        </div>

        <div className="max-h-[380px] overflow-y-auto divide-y divide-v4-border">
          {results.length === 0 ? (
            <div className="py-10 text-center text-[13px] text-v4-muted">
              {tr('No matching screens or aliases found.', '未找到匹配的页面或菜单别名')}
            </div>
          ) : (
            results.map((item) => (
              <button
                key={`${item.path}-${item.titleEn}`}
                type="button"
                onClick={() => {
                  handleClose();
                  if (item.action === 'OPEN_EXPORTS') {
                    onOpenExports();
                  } else {
                    onSelectPath(item.path, locale === 'en' ? item.titleEn : item.titleZh);
                  }
                }}
                className="flex w-full items-center justify-between gap-3 border-0 bg-transparent px-3 py-2.5 text-left hover:bg-v4-primary-tint rounded-lg transition-colors cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-[13.5px] font-semibold text-v4-ink truncate">
                    {locale === 'en' ? item.titleEn : item.titleZh}
                  </div>
                  <div className="text-[11.5px] text-v4-muted truncate">
                    {item.aliases.slice(0, 4).join(' · ')}
                  </div>
                </div>
                <span
                  className="shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                >
                  {item.category}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </Modal>
  );
};

export default GlobalCommandSearch;
